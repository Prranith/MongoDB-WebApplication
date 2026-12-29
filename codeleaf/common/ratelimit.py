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

Limits follow the load: rules named in ``adaptive_rules`` give callers more
room while the platform is quiet and less while it is busy (see
:mod:`codeleaf.common.load`). Every other rule, the security ones above all,
is applied exactly as declared.

When the bucket store fails (cluster down or full), rules in
``capacity_rules`` let the caller through: a student's answer matters more
than a limit. Every other rule (sign-in, codes, passwords, e-mails) answers
503 instead, because without its count it would allow unlimited attempts.

The bucket store is a Strategy: :class:`MongoBucketStore` keeps buckets
consistent across serverless instances with compare-and-set;
:class:`MemoryBucketStore` is for tests and single-process development.
"""

from __future__ import annotations

import math
import threading
from collections.abc import Collection as Names
from collections.abc import Mapping
from dataclasses import asdict, dataclass, replace
from typing import Any, Protocol

from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError, PyMongoError

from codeleaf.common.clock import Clock, SystemClock, iso, utc_from_timestamp
from codeleaf.common.errors import RateLimited, ServiceUnavailable, ValidationFailed
from codeleaf.common.live_settings import LiveSettings
from codeleaf.common.load import (
    ADAPTIVE_FIELDS,
    AdaptiveSettings,
    LoadMonitor,
    LoadReading,
    LoadSource,
    adaptive_limits,
)
from codeleaf.common.logging import get_logger
from codeleaf.common.persistence.mongo import LazyIndexes, Outage

log = get_logger(__name__)

MAX_BURST = 100


@dataclass(frozen=True)
class RateRule:
    """``burst`` requests at once, refilling one token every ``every`` seconds."""

    burst: int
    every: float
    description: str = ""

    def validated(self) -> RateRule:
        if not 1 <= self.burst <= MAX_BURST:
            raise ValidationFailed(f"burst must be between 1 and {MAX_BURST}")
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

    def scaled(self, multiplier: float, *, max_every: float) -> RateRule:
        """This rule with ``multiplier`` times the room: a larger burst and a faster refill, or the reverse.

        The refill is never slowed beyond ``max_every`` seconds (or the rule's own
        pace if that is slower), so load alone cannot keep a caller waiting longer.
        """
        if multiplier == 1.0:
            return self
        burst = min(MAX_BURST, max(1, math.floor(self.burst * multiplier + 0.5)))
        every = min(self.every / multiplier, max(self.every, max_every))
        return replace(self, burst=burst, every=round(every, 2))


@dataclass(frozen=True)
class Bucket:
    tokens: float
    updated: float
    version: int = 0
    stretch: float = 1.0  # how much slower than declared it refills: the load when the last token was taken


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
    def __init__(self, collection: Collection, clock: Clock | None = None, *, outage: Outage | None = None) -> None:
        self._collection = collection
        self._clock = clock or SystemClock()
        self._outage = outage or Outage(self._clock)
        self._indexes = LazyIndexes(collection, ttl=True)

    def load(self, key: str) -> Bucket | None:
        with self._outage.watch():
            doc = self._collection.find_one({"_id": key})
        return Bucket(doc["tokens"], doc["updated"], doc.get("version", 0), doc.get("stretch", 1.0)) if doc else None

    def save(self, key: str, bucket: Bucket, *, expected_version: int | None, ttl: float) -> bool:
        fields = {"tokens": bucket.tokens, "updated": bucket.updated, "version": bucket.version,
                  "stretch": bucket.stretch, "expireAt": utc_from_timestamp(self._clock.timestamp() + ttl)}
        with self._outage.watch():
            self._indexes.ensure()
            if expected_version is None:
                try:
                    self._collection.insert_one({"_id": key, **fields})
                    return True
                except DuplicateKeyError:
                    return False
            result = self._collection.update_one({"_id": key, "version": expected_version}, {"$set": fields})
            return result.modified_count == 1


@dataclass(frozen=True)
class LimitSettings:
    """Everything an operator can set, from one read of the live settings."""

    enabled: bool
    rules: dict[str, RateRule]
    adaptive: AdaptiveSettings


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
        settings = self.settings()
        return settings.enabled, settings.rules

    def settings(self) -> LimitSettings:
        return self._settings_from(self._overrides())

    def rules(self) -> dict[str, RateRule]:
        return self._rules_from(self._overrides())

    def enabled(self) -> bool:
        return self._enabled_from(self._overrides())

    def update(self, *, enabled: bool | None = None, rules: dict[str, dict] | None = None,
               adaptive: Mapping[str, Any] | None = None, actor: str = "") -> None:
        """Validate every change first, then persist; nothing changes if any entry is invalid.

        ``adaptive`` holds only the settings to change; a value of ``None`` resets that one.
        """
        if self._settings is None:
            raise ValidationFailed("Live rate-limit settings are not configured")
        replacements: dict[str, RateRule | None] = {}
        for name, value in (rules or {}).items():
            if name not in self._defaults:
                raise ValidationFailed(f"Unknown rate limit {name!r}")
            replacements[name] = None if value is None else RateRule.from_override(value)
        stored = self._settings.overrides()
        current = dict(stored.get("rules") or {})
        for name, rule in replacements.items():
            if rule is None:
                current.pop(name, None)
            else:
                current[name] = rule.as_override()
        changes: dict[str, Any] = {"rules": current}
        if enabled is not None:  # None means "leave the switch as it is", not "reset it"
            changes["enabled"] = enabled
        if adaptive:
            changes["adaptive"] = self._adaptive_changes(stored.get("adaptive"), adaptive)
        self._settings.update(changes, actor=actor)

    def snapshot(self) -> dict[str, Any]:
        overrides = self._overrides()
        settings = self._settings_from(overrides)
        return {"enabled": settings.enabled, "envEnabled": self._enabled_by_env,
                "rules": {name: asdict(rule) for name, rule in settings.rules.items()},
                "defaults": {name: asdict(rule) for name, rule in self._defaults.items()},
                "adaptive": {**settings.adaptive.to_wire(), "defaults": AdaptiveSettings().to_wire(),
                             "limits": adaptive_limits()},
                "updatedAt": iso(overrides.get("updatedAt")),
                "updatedBy": overrides.get("updatedBy")}

    @staticmethod
    def _adaptive_changes(stored: Any, changes: Mapping[str, Any]) -> dict[str, Any] | None:
        """The adaptive overrides to store after ``changes``; None when all are back to the defaults."""
        unknown = [name for name in changes if name not in ADAPTIVE_FIELDS]
        if unknown:
            raise ValidationFailed(f"Unknown adaptive setting {unknown[0]!r}")
        kept = {k: v for k, v in (stored if isinstance(stored, Mapping) else {}).items() if k in ADAPTIVE_FIELDS}
        merged = {k: v for k, v in {**kept, **changes}.items() if v is not None}
        wire = AdaptiveSettings().changed(merged).to_wire()  # raises if the combination is invalid
        return {name: wire[name] for name in merged} or None

    def _overrides(self) -> dict[str, Any]:
        return self._settings.overrides() if self._settings else {}

    def _settings_from(self, overrides: Mapping[str, Any]) -> LimitSettings:
        return LimitSettings(self._enabled_from(overrides), self._rules_from(overrides),
                             AdaptiveSettings().overlaid(overrides.get("adaptive")))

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

    def __init__(self, store: BucketStore, clock: Clock | None = None, *, max_attempts: int = 5,
                 strict_attempts: int = 20) -> None:
        self._store = store
        self._clock = clock or SystemClock()
        self._max_attempts = max_attempts
        self._strict_attempts = strict_attempts

    def take(self, rule_name: str, rule: RateRule, subject: str, *, declared: RateRule | None = None,
             strict: bool = False) -> None:
        """Take one token for ``subject`` or raise :class:`RateLimited`.

        ``rule`` is what applies now, ``declared`` the rule before the load changed
        it. Until the next token is taken the bucket refills at the pace of the last
        one, whatever each instance makes of the load meanwhile, so ``retry_after``
        is what the caller will really wait. A changed declaration counts at once.

        Many callers racing for one bucket: a ``strict`` rule (passwords, codes) refuses the
        ones that could not be counted, any other lets them through.
        """
        declared = declared or rule
        stretch = rule.every / declared.every
        key = f"{rule_name}:{subject}"
        ttl = rule.burst * rule.every + 60
        for _ in range(self._strict_attempts if strict else self._max_attempts):
            now = self._clock.timestamp()
            current = self._store.load(key)
            every = declared.every * (current.stretch if current else stretch)
            tokens = float(rule.burst) if current is None else min(
                float(rule.burst), current.tokens + max(0.0, now - current.updated) / every)
            if tokens < 1.0:
                raise RateLimited("You're going a little fast. Please wait a moment and try again.",
                                  retry_after=(1.0 - tokens) * every,
                                  details={"rule": rule_name, "limit": {"burst": rule.burst, "every": round(every, 2)}})
            next_version = (current.version + 1) if current else 0
            if self._store.save(key, Bucket(tokens - 1.0, now, next_version, stretch),
                                expected_version=current.version if current else None, ttl=ttl):
                return
        if strict:
            raise RateLimited("You're going a little fast. Please wait a moment and try again.", retry_after=1.0,
                              details={"rule": rule_name, "limit": {"burst": rule.burst, "every": rule.every}})


class RateLimitGate(Protocol):
    """What a router needs from rate limiting: take a token or raise."""

    def check(self, rule_name: str, subject: str) -> None: ...


class RateLimiter:
    """Facade over :class:`RateRuleCatalog`, :class:`LoadMonitor` and :class:`TokenBucket`.

    ``adaptive_rules`` names the rules that follow the load; a rule not named
    there keeps its declared values whatever the load is. ``capacity_rules``
    names the rules that let callers through while the store fails; the
    adaptive ones always do. ``outage`` is the one the store reports to.
    """

    def __init__(self, store: BucketStore, settings: LiveSettings | None = None, *, enabled: bool = True,
                 clock: Clock | None = None, load: LoadMonitor | None = None,
                 adaptive_rules: Names[str] = (), capacity_rules: Names[str] = (),
                 outage: Outage | None = None) -> None:
        self._catalog = RateRuleCatalog(settings, enabled_by_env=enabled)
        self._bucket = TokenBucket(store, clock)
        self._load = load or LoadMonitor(clock)
        self._adaptive_rules = frozenset(adaptive_rules)
        self._capacity_rules = self._adaptive_rules | frozenset(capacity_rules)
        self._outage = outage or Outage(clock)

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

    def update(self, *, enabled: bool | None = None, rules: dict[str, dict] | None = None,
               adaptive: Mapping[str, Any] | None = None, actor: str = "") -> None:
        self._catalog.update(enabled=enabled, rules=rules, adaptive=adaptive, actor=actor)

    def snapshot(self) -> dict[str, Any]:
        """The settings, the current load and what each rule comes to under it."""
        settings = self._catalog.settings()
        reading = self._load.reading(settings.adaptive)
        snapshot = self._catalog.snapshot()
        snapshot["adaptive"]["rules"] = sorted(self._adaptive_rules & set(settings.rules))
        snapshot["load"] = reading.to_wire()
        snapshot["effective"] = {
            name: {**self._effective(name, rule, reading, settings.adaptive).as_override(),
                   "adaptive": name in self._adaptive_rules}
            for name, rule in settings.rules.items()}
        return snapshot

    # Load ----------------------------------------------------------------
    def observe(self, source: LoadSource) -> None:
        """Let ``source`` inform the adaptive rules. Called while the platform is being composed."""
        self._load.observe(source)

    def _effective(self, name: str, rule: RateRule, reading: LoadReading, adaptive: AdaptiveSettings) -> RateRule:
        if name not in self._adaptive_rules:
            return rule
        return rule.scaled(reading.multiplier, max_every=adaptive.max_wait_seconds)

    # Enforcement --------------------------------------------------------
    def check(self, rule_name: str, subject: str) -> None:
        """Take one token for ``subject`` under ``rule_name`` or raise :class:`RateLimited`.

        With the bucket store failing, a capacity rule passes and any other
        rule raises :class:`ServiceUnavailable`.
        """
        settings = self._catalog.settings()
        if not settings.enabled:
            return
        declared = settings.rules.get(rule_name)
        if declared is None:
            raise KeyError(f"Rate limit {rule_name!r} is not defined")
        optional = rule_name in self._capacity_rules
        if optional and self._outage.skip():
            return
        try:
            self._take(rule_name, declared, subject, settings.adaptive)
        except PyMongoError as exc:
            log.warning("rate_limit_store_failed", rule=rule_name, allowed=optional, error=str(exc)[:200])
            if not optional:
                raise ServiceUnavailable("This is not available right now. Please try again in a moment.") from exc

    def _take(self, rule_name: str, declared: RateRule, subject: str, adaptive: AdaptiveSettings) -> None:
        """Take the token. A refusal under an adaptive rule says how busy the platform is (``level``) and whether
        that is what tightened the limit (``tightened``), so the caller can be told why."""
        if rule_name not in self._adaptive_rules:
            # Never pays for a load reading.
            self._bucket.take(rule_name, declared, subject, strict=rule_name not in self._capacity_rules)
            return
        reading = self._load.reading(adaptive)
        rule = self._effective(rule_name, declared, reading, adaptive)
        try:
            self._bucket.take(rule_name, rule, subject, declared=declared)
        except RateLimited as limited:
            limited.details.update(level=reading.level.value,
                                   tightened=limited.details["limit"]["every"] > declared.every)
            raise
