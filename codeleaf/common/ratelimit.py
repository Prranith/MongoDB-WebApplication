"""Token-bucket rate limiting shared by all instances.

Services declare their rules at registration (``limiter.define(...)``), so the
set of limits grows and shrinks with the enabled services and the admin
console lists exactly what is running. Operators can retune rules live.

Responsibilities are split (Single Responsibility):

* :class:`RateRuleCatalog` owns the rules: declared defaults, live operator
  overrides, validation and persistence.
* :class:`TokenBucket` owns the algorithm: take one token or raise.
* :class:`RateLimiter` is a Facade over both, so the container binding, the
  service modules (``define``) and the admin port (``snapshot``/``update``)
  keep one object to talk to.
* :class:`RateLimitGate` is the narrow port routers depend on (Interface
  Segregation): they only ever call ``check``.

The bucket store is a Strategy: :class:`MongoBucketStore` keeps buckets
consistent across serverless instances with compare-and-set;
:class:`MemoryBucketStore` is for tests and single-process development.
"""

from __future__ import annotations

import threading
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from typing import Any, Protocol

from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError

from codeleaf.common.clock import Clock, SystemClock, iso, utc_from_timestamp
from codeleaf.common.errors import RateLimited, ValidationFailed
from codeleaf.common.live_settings import LiveSettings
from codeleaf.common.persistence.mongo import ensure_ttl_index


@dataclass(frozen=True)
class RateRule:
    """``burst`` requests at once, refilling one token every ``every`` seconds."""

    burst: int
    every: float
    description: str = ""

    def validated(self) -> RateRule:
        if not 1 <= self.burst <= 100:
            raise ValidationFailed("burst must be between 1 and 100")
        if not 0.5 <= self.every <= 600:
            raise ValidationFailed("every must be between 0.5 and 600 seconds")
        return self

    @classmethod
    def from_override(cls, value: Mapping[str, Any], description: str = "") -> RateRule:
        """Parse and validate an operator override ``{"burst": .., "every": ..}``.

        Raises :class:`ValidationFailed` for anything malformed, so stored and
        submitted overrides share one parsing rule.
        """
        try:
            rule = cls(int(value["burst"]), float(value["every"]), description)
        except (KeyError, TypeError, ValueError) as exc:
            raise ValidationFailed("A rate limit needs numeric burst and every values") from exc
        return rule.validated()

    def as_override(self) -> dict[str, Any]:
        return {"burst": self.burst, "every": self.every}


@dataclass(frozen=True)
class Bucket:
    tokens: float
    updated: float
    version: int = 0


class BucketStore(Protocol):
    def load(self, key: str) -> Bucket | None: ...

    def save(self, key: str, bucket: Bucket, *, expected_version: int | None, ttl: float) -> bool:
        """Persist if the stored version still equals ``expected_version``."""


class MemoryBucketStore:
    def __init__(self) -> None:
        self._buckets: dict[str, Bucket] = {}
        self._lock = threading.Lock()

    def load(self, key: str) -> Bucket | None:
        with self._lock:
            return self._buckets.get(key)

    def save(self, key: str, bucket: Bucket, *, expected_version: int | None, ttl: float) -> bool:
        with self._lock:
            current = self._buckets.get(key)
            if (current.version if current else None) != expected_version:
                return False
            self._buckets[key] = bucket
            return True


class MongoBucketStore:
    def __init__(self, collection: Collection, clock: Clock | None = None) -> None:
        self._collection = collection
        self._clock = clock or SystemClock()
        ensure_ttl_index(collection)

    def load(self, key: str) -> Bucket | None:
        doc = self._collection.find_one({"_id": key})
        return Bucket(doc["tokens"], doc["updated"], doc.get("version", 0)) if doc else None

    def save(self, key: str, bucket: Bucket, *, expected_version: int | None, ttl: float) -> bool:
        fields = {"tokens": bucket.tokens, "updated": bucket.updated, "version": bucket.version,
                  "expireAt": utc_from_timestamp(self._clock.timestamp() + ttl)}
        if expected_version is None:
            try:
                self._collection.insert_one({"_id": key, **fields})
                return True
            except DuplicateKeyError:
                return False
        result = self._collection.update_one({"_id": key, "version": expected_version}, {"$set": fields})
        return result.modified_count == 1


class RateRuleCatalog:
    """Declared rules plus live operator overrides (Repository over :class:`LiveSettings`)."""

    def __init__(self, settings: LiveSettings | None = None, *, enabled_by_env: bool = True) -> None:
        self._settings = settings
        self._enabled_by_env = enabled_by_env
        self._defaults: dict[str, RateRule] = {}

    @property
    def enabled_by_env(self) -> bool:
        return self._enabled_by_env

    def define(self, name: str, rule: RateRule) -> None:
        self._defaults[name] = rule.validated()

    def defaults(self) -> dict[str, RateRule]:
        return dict(self._defaults)

    def current(self) -> tuple[bool, dict[str, RateRule]]:
        """(enabled, effective rules) from a single read of the live overrides."""
        overrides = self._overrides()
        return self._enabled_from(overrides), self._rules_from(overrides)

    def rules(self) -> dict[str, RateRule]:
        return self._rules_from(self._overrides())

    def enabled(self) -> bool:
        return self._enabled_from(self._overrides())

    def update(self, *, enabled: bool | None = None, rules: dict[str, dict] | None = None, actor: str = "") -> None:
        """Validate every change first, then persist; nothing changes if any entry is invalid."""
        if self._settings is None:
            raise ValidationFailed("Live rate-limit settings are not configured")
        replacements: dict[str, RateRule | None] = {}
        for name, value in (rules or {}).items():
            if name not in self._defaults:
                raise ValidationFailed(f"Unknown rate limit {name!r}")
            replacements[name] = None if value is None else RateRule.from_override(value)
        current = dict(self._settings.overrides().get("rules") or {})
        for name, rule in replacements.items():
            if rule is None:
                current.pop(name, None)
            else:
                current[name] = rule.as_override()
        changes: dict[str, Any] = {"rules": current}
        if enabled is not None:  # None means "leave the switch as it is", not "reset it"
            changes["enabled"] = enabled
        self._settings.update(changes, actor=actor)

    def snapshot(self) -> dict[str, Any]:
        overrides = self._overrides()
        return {"enabled": self._enabled_from(overrides), "envEnabled": self._enabled_by_env,
                "rules": {name: asdict(rule) for name, rule in self._rules_from(overrides).items()},
                "defaults": {name: asdict(rule) for name, rule in self._defaults.items()},
                "updatedAt": iso(overrides.get("updatedAt")),
                "updatedBy": overrides.get("updatedBy")}

    def _overrides(self) -> dict[str, Any]:
        return self._settings.overrides() if self._settings else {}

    def _enabled_from(self, overrides: Mapping[str, Any]) -> bool:
        if not self._enabled_by_env:
            return False
        if self._settings is None:
            return True
        return bool(overrides.get("enabled", True))

    def _rules_from(self, overrides: Mapping[str, Any]) -> dict[str, RateRule]:
        result = dict(self._defaults)
        for name, value in (overrides.get("rules") or {}).items():
            if name in result and isinstance(value, dict):
                try:
                    result[name] = RateRule.from_override(value, result[name].description)
                except ValidationFailed:  # an invalid stored override is ignored
                    continue
        return result


class TokenBucket:
    """The token-bucket algorithm over a :class:`BucketStore` (optimistic compare-and-set)."""

    def __init__(self, store: BucketStore, clock: Clock | None = None, *, max_attempts: int = 5) -> None:
        self._store = store
        self._clock = clock or SystemClock()
        self._max_attempts = max_attempts

    def take(self, rule_name: str, rule: RateRule, subject: str) -> None:
        """Take one token for ``subject`` or raise :class:`RateLimited`."""
        key = f"{rule_name}:{subject}"
        ttl = rule.burst * rule.every + 60
        for _ in range(self._max_attempts):
            now = self._clock.timestamp()
            current = self._store.load(key)
            tokens = float(rule.burst) if current is None else min(
                float(rule.burst), current.tokens + max(0.0, now - current.updated) / rule.every)
            if tokens < 1.0:
                retry_after = (1.0 - tokens) * rule.every
                raise RateLimited("You're going a little fast. Please wait a moment and try again.",
                                  retry_after=retry_after, details={"rule": rule_name})
            next_version = (current.version + 1) if current else 0
            if self._store.save(key, Bucket(tokens - 1.0, now, next_version),
                                expected_version=current.version if current else None, ttl=ttl):
                return
        # Heavy contention on one bucket: fail open rather than block a user on a race.


class RateLimitGate(Protocol):
    """What a router needs from rate limiting: take a token or raise."""

    def check(self, rule_name: str, subject: str) -> None: ...


class RateLimiter:
    """Facade over :class:`RateRuleCatalog` and :class:`TokenBucket`."""

    def __init__(self, store: BucketStore, settings: LiveSettings | None = None, *, enabled: bool = True,
                 clock: Clock | None = None) -> None:
        self._catalog = RateRuleCatalog(settings, enabled_by_env=enabled)
        self._bucket = TokenBucket(store, clock)

    @property
    def catalog(self) -> RateRuleCatalog:
        return self._catalog

    # Rule catalogue -----------------------------------------------------
    def define(self, name: str, rule: RateRule) -> None:
        self._catalog.define(name, rule)

    def rules(self) -> dict[str, RateRule]:
        return self._catalog.rules()

    def enabled(self) -> bool:
        return self._catalog.enabled()

    def update(self, *, enabled: bool | None = None, rules: dict[str, dict] | None = None, actor: str = "") -> None:
        self._catalog.update(enabled=enabled, rules=rules, actor=actor)

    def snapshot(self) -> dict[str, Any]:
        return self._catalog.snapshot()

    # Enforcement --------------------------------------------------------
    def check(self, rule_name: str, subject: str) -> None:
        """Take one token for ``subject`` under ``rule_name`` or raise :class:`RateLimited`."""
        enabled, rules = self._catalog.current()
        if not enabled:
            return
        rule = rules.get(rule_name)
        if rule is None:
            raise KeyError(f"Rate limit {rule_name!r} is not defined")
        self._bucket.take(rule_name, rule, subject)
