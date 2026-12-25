from __future__ import annotations

import mongomock
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import RateLimited, ValidationFailed
from codeleaf.common.live_settings import LiveSettings
from codeleaf.common.ratelimit import (
    Bucket,
    MemoryBucketStore,
    RateLimiter,
    RateRule,
    RateRuleCatalog,
    TokenBucket,
)

DEFAULT = RateRule(5, 10.0, "Demo rule")


def _settings(clock: FrozenClock | None = None) -> LiveSettings:
    collection = mongomock.MongoClient(tz_aware=True).db.live_settings
    return LiveSettings(collection, "rate_limits", clock=clock or FrozenClock())


def _limiter(settings: LiveSettings | None = None, *, enabled: bool = True,
             clock: FrozenClock | None = None) -> RateLimiter:
    limiter = RateLimiter(MemoryBucketStore(), settings, enabled=enabled, clock=clock or FrozenClock())
    limiter.define("a", DEFAULT)
    limiter.define("b", RateRule(3, 1.0))
    return limiter


# RateRule ---------------------------------------------------------------------
def test_rule_from_override_parses_and_validates() -> None:
    assert RateRule.from_override({"burst": "7", "every": 2}, "d") == RateRule(7, 2.0, "d")
    for bad in ({"burst": 1}, {"burst": "x", "every": 1}, {"burst": 0, "every": 1}, {"burst": 1, "every": 0.1}):
        with pytest.raises(ValidationFailed):
            RateRule.from_override(bad)


# Live settings isolation ------------------------------------------------------
def test_overrides_are_private_copies() -> None:
    settings = _settings()
    settings.update({"rules": {"a": {"burst": 2, "every": 5.0}}})

    settings.overrides()["rules"]["a"]["burst"] = 99

    assert settings.overrides()["rules"]["a"]["burst"] == 2


def test_invalid_update_changes_nothing_even_in_the_cache() -> None:
    settings = _settings()
    limiter = _limiter(settings)
    limiter.update(rules={"b": {"burst": 2, "every": 5}})

    with pytest.raises(ValidationFailed):
        limiter.update(rules={"a": {"burst": 1, "every": 60}, "zzz": {"burst": 1, "every": 60}})
    with pytest.raises(ValidationFailed):
        limiter.update(rules={"a": {"burst": 1, "every": 60}, "b": {"burst": 1000, "every": 60}})

    rules = limiter.rules()
    assert rules["a"] == DEFAULT
    assert rules["b"] == RateRule(2, 5.0)


def test_valid_update_round_trips_through_rules_and_snapshot() -> None:
    limiter = _limiter(_settings())

    limiter.update(enabled=False, rules={"a": {"burst": 2, "every": 4}}, actor="ops@example.com")

    assert limiter.rules()["a"] == RateRule(2, 4.0, "Demo rule")
    snapshot = limiter.snapshot()
    assert snapshot["enabled"] is False and snapshot["envEnabled"] is True
    assert snapshot["rules"]["a"] == {"burst": 2, "every": 4.0, "description": "Demo rule"}
    assert snapshot["defaults"]["a"]["burst"] == 5
    assert snapshot["updatedBy"] == "ops@example.com" and snapshot["updatedAt"].endswith("Z")

    limiter.update(rules={"a": None})
    assert limiter.rules()["a"] == DEFAULT and limiter.enabled() is False


def test_update_without_live_settings_is_refused() -> None:
    with pytest.raises(ValidationFailed):
        _limiter(None).update(rules={})


# Catalog -------------------------------------------------------------------------
def test_catalog_ignores_invalid_or_unknown_stored_overrides() -> None:
    settings = _settings()
    settings.update({"rules": {"a": {"burst": 500, "every": 1}, "b": "junk", "gone": {"burst": 1, "every": 1}}})
    catalog = RateRuleCatalog(settings)
    catalog.define("a", DEFAULT)
    catalog.define("b", RateRule(3, 1.0))

    enabled, rules = catalog.current()

    assert enabled is True
    assert rules == {"a": DEFAULT, "b": RateRule(3, 1.0)}


def test_catalog_enabled_switches() -> None:
    assert RateRuleCatalog(None).enabled() is True
    assert RateRuleCatalog(None, enabled_by_env=False).enabled() is False
    settings = _settings()
    settings.update({"enabled": False})
    assert RateRuleCatalog(settings).current()[0] is False


# Token bucket -----------------------------------------------------------------------
def test_token_bucket_exhausts_then_refills() -> None:
    clock = FrozenClock()
    bucket = TokenBucket(MemoryBucketStore(), clock)
    rule = RateRule(2, 10.0)

    bucket.take("r", rule, "u1")
    bucket.take("r", rule, "u1")
    with pytest.raises(RateLimited) as caught:
        bucket.take("r", rule, "u1")
    assert caught.value.retry_after == pytest.approx(10.0)
    assert caught.value.details["rule"] == "r"

    bucket.take("r", rule, "u2")  # buckets are per subject
    clock.advance(10)
    bucket.take("r", rule, "u1")


def test_token_bucket_fails_open_under_contention() -> None:
    class AlwaysConflicts(MemoryBucketStore):
        def save(self, *args, **kwargs) -> bool:
            return False

    TokenBucket(AlwaysConflicts(), FrozenClock(), max_attempts=2).take("r", RateRule(1, 1.0), "u")


def test_memory_bucket_store_compare_and_set() -> None:
    store = MemoryBucketStore()

    assert store.save("k", Bucket(1.0, 0.0, 0), expected_version=None, ttl=60) is True
    assert store.save("k", Bucket(2.0, 0.0, 1), expected_version=None, ttl=60) is False
    assert store.save("k", Bucket(2.0, 0.0, 1), expected_version=5, ttl=60) is False
    assert store.save("k", Bucket(0.5, 1.0, 1), expected_version=0, ttl=60) is True
    assert store.load("k") == Bucket(0.5, 1.0, 1) and store.load("missing") is None


# Facade --------------------------------------------------------------------------------
def test_check_reads_settings_once_per_call(monkeypatch) -> None:
    settings = _settings()
    limiter = _limiter(settings)
    calls = []
    original = settings.overrides
    monkeypatch.setattr(settings, "overrides", lambda: calls.append(1) or original())

    limiter.check("a", "u1")

    assert len(calls) == 1


def test_check_enforces_skips_when_disabled_and_rejects_unknown_rules() -> None:
    limiter = _limiter(None)
    for _ in range(3):
        limiter.check("b", "u1")
    with pytest.raises(RateLimited):
        limiter.check("b", "u1")
    with pytest.raises(KeyError):
        limiter.check("nope", "u1")

    disabled = _limiter(None, enabled=False)
    for _ in range(10):
        disabled.check("b", "u1")
