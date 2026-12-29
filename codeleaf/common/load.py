"""How busy the platform is, and how much room that leaves each caller.

Many short-lived instances serve the same students, so load is read from what
they already share (the job queue, the request log) and never from one
process's own counters.

* :class:`LoadSource` is the port a signal comes in through. The jobs service
  and :mod:`codeleaf.common.traffic` implement it; this module knows neither.
* :class:`LoadPolicy` is the Strategy that turns signals into a level and a
  multiplier (:class:`ThresholdPolicy` today). It is pure.
* :class:`LoadMonitor` reads the sources sparingly, smooths what it sees and
  keeps the last reading for every request in between.
* :class:`AdaptiveSettings` are the numbers an administrator can change.

A multiplier above 1 gives callers more room, below 1 less; exactly 1 means
"as declared", which is also what an unknown load gives.
"""

from __future__ import annotations

import math
import threading
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, fields, replace
from datetime import datetime
from enum import Enum
from typing import Any, Protocol

from codeleaf.common.clock import Clock, SystemClock, iso
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.logging import get_logger

log = get_logger(__name__)


class LoadLevel(str, Enum):
    QUIET = "quiet"
    NORMAL = "normal"
    BUSY = "busy"
    VERY_BUSY = "very_busy"


#: Least to most loaded, for stepping between neighbours.
LEVELS = (LoadLevel.QUIET, LoadLevel.NORMAL, LoadLevel.BUSY, LoadLevel.VERY_BUSY)


# Settings ---------------------------------------------------------------------
@dataclass(frozen=True)
class NumberRange:
    low: float
    high: float


#: Wire name -> (attribute, allowed range) of every number an administrator can set.
NUMBER_SETTINGS: dict[str, tuple[str, NumberRange]] = {
    "floor": ("floor", NumberRange(0.25, 1.0)),
    "ceiling": ("ceiling", NumberRange(1.0, 3.0)),
    "quietBelow": ("quiet_below", NumberRange(0.05, 2.0)),
    "busyAbove": ("busy_above", NumberRange(0.1, 5.0)),
    "veryBusyAbove": ("very_busy_above", NumberRange(0.2, 10.0)),
    "queueWaitSeconds": ("queue_wait_seconds", NumberRange(1.0, 120.0)),
    "requestsPerMinute": ("requests_per_minute", NumberRange(10.0, 1_000_000.0)),
    "maxWaitSeconds": ("max_wait_seconds", NumberRange(5.0, 300.0)),
}
ADAPTIVE_FIELDS = ("enabled", *NUMBER_SETTINGS)


@dataclass(frozen=True)
class AdaptiveSettings:
    """Load is measured as pressure: 0 is idle, 1 is everything in use."""

    enabled: bool = True
    floor: float = 0.5                  # the multiplier when very busy
    ceiling: float = 1.5                # the multiplier when quiet
    quiet_below: float = 0.3            # pressure up to which the platform is quiet
    busy_above: float = 0.8
    very_busy_above: float = 1.6
    queue_wait_seconds: float = 10.0    # a queue wait that adds 1 to the pressure
    #: Traffic that counts as pressure 1. An open exam page alone sends about 22 requests a minute
    #: (status polls, heartbeats), so 300 students at work make some 8,000 and must stay below "busy".
    requests_per_minute: float = 15_000.0
    max_wait_seconds: float = 45.0      # load never spaces a caller's requests further apart than this

    def to_wire(self) -> dict[str, Any]:
        return {"enabled": self.enabled,
                **{name: getattr(self, attribute) for name, (attribute, _) in NUMBER_SETTINGS.items()}}

    def overlaid(self, overrides: Any) -> AdaptiveSettings:
        """These values with valid stored overrides applied; an invalid set is ignored as a whole."""
        if not isinstance(overrides, Mapping):
            return self
        try:
            return self.changed({k: v for k, v in overrides.items() if k in ADAPTIVE_FIELDS and v is not None})
        except ValidationFailed:
            return self

    def changed(self, changes: Mapping[str, Any]) -> AdaptiveSettings:
        """These values with ``changes`` (wire names) applied; raises :class:`ValidationFailed`."""
        values: dict[str, Any] = {}
        for name, value in changes.items():
            if name == "enabled":
                if not isinstance(value, bool):
                    raise ValidationFailed("adaptive.enabled must be true or false")
                values["enabled"] = value
            elif name in NUMBER_SETTINGS:
                attribute, allowed = NUMBER_SETTINGS[name]
                values[attribute] = _number(name, value, allowed)
            else:
                raise ValidationFailed(f"Unknown adaptive setting {name!r}")
        result = replace(self, **values)
        if not result.quiet_below < result.busy_above < result.very_busy_above:
            raise ValidationFailed("The thresholds must rise: quietBelow, then busyAbove, then veryBusyAbove")
        return result


def _number(name: str, value: Any, allowed: NumberRange) -> float:
    try:
        number = float("nan") if isinstance(value, bool) else float(value)
    except (TypeError, ValueError):
        number = float("nan")
    if not allowed.low <= number <= allowed.high:  # also false for NaN
        raise ValidationFailed(f"adaptive.{name} must be between {allowed.low:g} and {allowed.high:g}")
    return number


def adaptive_limits() -> dict[str, dict[str, float]]:
    """The allowed range of every number, for the console's form."""
    return {name: {"min": allowed.low, "max": allowed.high} for name, (_, allowed) in NUMBER_SETTINGS.items()}


# Signals ----------------------------------------------------------------------
@dataclass(frozen=True)
class LoadSignals:
    """What one source measured; ``None`` where it has nothing to say."""

    queued: int | None = None
    running: int | None = None
    slots: int | None = None
    expected_wait_seconds: float | None = None  # how long a job submitted now would wait to start
    average_wait_ms: int | None = None
    average_run_ms: int | None = None
    requests_per_minute: int | None = None
    active_callers: int | None = None

    def merged(self, other: LoadSignals) -> LoadSignals:
        known = {f.name: getattr(other, f.name) for f in fields(other) if getattr(other, f.name) is not None}
        return replace(self, **known)

    def to_wire(self) -> dict[str, Any]:
        return {"queued": self.queued, "running": self.running, "slots": self.slots,
                "expectedWaitSeconds": self.expected_wait_seconds, "avgWaitMs": self.average_wait_ms,
                "avgRunMs": self.average_run_ms, "requestsPerMinute": self.requests_per_minute,
                "activeCallers": self.active_callers}


class LoadSource(Protocol):
    def read_load(self) -> LoadSignals | None:
        """One cheap, indexed read. None (or raising) means the signal is unavailable."""


# Policy -----------------------------------------------------------------------
class LoadPolicy(Protocol):
    def pressures(self, signals: LoadSignals, settings: AdaptiveSettings) -> dict[str, float]:
        """Pressure per cause (``queue``, ``requests``); empty when nothing is known."""

    def multiplier(self, pressure: float, settings: AdaptiveSettings) -> float: ...

    def level(self, pressure: float, settings: AdaptiveSettings, previous: LoadLevel | None) -> LoadLevel: ...


class ThresholdPolicy:
    """Straight lines between the thresholds, so the multiplier never jumps.

    ::

        ceiling ──┐
                   ╲
                1   └────┐
                          ╲
        floor              └────
             quiet      busy   very busy     pressure
    """

    #: A level is only left once the pressure is this share past its threshold.
    MARGIN = 0.1

    def pressures(self, signals: LoadSignals, settings: AdaptiveSettings) -> dict[str, float]:
        found: dict[str, float] = {}
        if signals.running is not None and signals.slots:
            waiting = (signals.expected_wait_seconds or 0.0) / settings.queue_wait_seconds
            found["queue"] = signals.running / signals.slots + waiting
        if signals.requests_per_minute is not None:
            found["requests"] = signals.requests_per_minute / settings.requests_per_minute
        return found

    def multiplier(self, pressure: float, settings: AdaptiveSettings) -> float:
        settled = (settings.quiet_below + settings.busy_above) / 2  # from here to busy: exactly as declared
        if pressure <= settled:
            return _between(pressure, settings.quiet_below, settled, settings.ceiling, 1.0)
        return _between(pressure, settings.busy_above, settings.very_busy_above, 1.0, settings.floor)

    def level(self, pressure: float, settings: AdaptiveSettings, previous: LoadLevel | None) -> LoadLevel:
        edges = (settings.quiet_below, settings.busy_above, settings.very_busy_above)
        plain = sum(pressure > edge for edge in edges)
        if previous is None:
            return LEVELS[plain]
        at = LEVELS.index(previous)
        if plain > at and pressure <= edges[at] * (1 + self.MARGIN):
            return previous
        if plain < at and pressure >= edges[at - 1] * (1 - self.MARGIN):
            return previous
        return LEVELS[plain]


def _between(value: float, start: float, end: float, first: float, last: float) -> float:
    """``first`` up to ``start``, ``last`` from ``end``, a straight line in between."""
    if value <= start:
        return first
    if value >= end:
        return last
    return first + (last - first) * (value - start) / (end - start)


# Monitor ----------------------------------------------------------------------
@dataclass(frozen=True)
class LoadReading:
    """What the limits currently go by. ``cause`` is the signal under most pressure."""

    available: bool = False
    level: LoadLevel = LoadLevel.NORMAL
    multiplier: float = 1.0
    pressure: float = 0.0
    cause: str | None = None
    signals: LoadSignals = LoadSignals()
    measured_at: datetime | None = None

    def to_wire(self) -> dict[str, Any]:
        return {"available": self.available, "level": self.level.value, "multiplier": round(self.multiplier, 2),
                "pressure": round(self.pressure, 2), "cause": self.cause, "signals": self.signals.to_wire(),
                "measuredAt": iso(self.measured_at)}


UNKNOWN_LOAD = LoadReading()


@dataclass
class _Tracked:
    source: LoadSource
    signals: LoadSignals | None = None
    read_at: float = float("-inf")
    due_at: float = float("-inf")


class LoadMonitor:
    """The current :class:`LoadReading`, refreshed in passing by the requests that need it.

    At most every ``REFRESH_SECONDS`` one request reads **one** source, the one
    read longest ago; every other request uses the reading already there. So a
    refresh costs one small query however many sources there are. A cold or
    long idle instance starts with the first source.
    """

    REFRESH_SECONDS = 3.0
    #: Signals older than this are dropped (an instance that sat idle starts afresh).
    STALE_SECONDS = 30.0
    #: A source that failed is left alone this long, so an unreachable database is not waited for repeatedly.
    RETRY_SECONDS = 30.0
    #: Time constant of the smoothing: a sudden change is about two thirds visible after this long.
    SMOOTHING_SECONDS = 15.0
    #: The multiplier in use only moves by at least this much.
    STEP = 0.05

    def __init__(self, clock: Clock | None = None, policy: LoadPolicy | None = None,
                 sources: Sequence[LoadSource] = ()) -> None:
        self._clock = clock or SystemClock()
        self._policy = policy or ThresholdPolicy()
        self._tracked = [_Tracked(source) for source in sources]
        self._lock = threading.Lock()
        self._refreshing = False
        self._next_refresh = float("-inf")
        self._smoothed_at: float | None = None
        self._pressures: dict[str, float] = {}
        self._settings: AdaptiveSettings | None = None
        self._reading = UNKNOWN_LOAD

    def observe(self, source: LoadSource) -> None:
        """Add a source. Called while the platform is being composed."""
        with self._lock:
            self._tracked.append(_Tracked(source))

    def reading(self, settings: AdaptiveSettings) -> LoadReading:
        """The current reading; :data:`UNKNOWN_LOAD` when adapting is off or nothing could be measured."""
        if not settings.enabled:
            return UNKNOWN_LOAD
        due = self._claim_refresh()
        if due is None:
            with self._lock:
                if settings != self._settings:  # an administrator changed them: apply at once
                    self._evaluate(settings, settled=False)
                return self._reading
        signals = _read(due.source)
        now = self._clock.monotonic()
        with self._lock:
            due.signals = signals
            due.read_at = now
            due.due_at = now if signals is not None else now + self.RETRY_SECONDS
            self._smooth(settings, now)
            self._evaluate(settings, settled=settings == self._settings)
            self._refreshing = False
            return self._reading

    # Internals ----------------------------------------------------------------
    def _claim_refresh(self) -> _Tracked | None:
        """The source this caller must read now, or None (not due, or another thread is at it)."""
        now = self._clock.monotonic()
        with self._lock:
            if self._refreshing or now < self._next_refresh:
                return None
            ready = [t for t in self._tracked if t.due_at <= now]
            self._next_refresh = now + self.REFRESH_SECONDS
            if not ready:
                self._drop_stale(now)
                return None
            self._refreshing = True
            # Longest unread first; after an idle spell every source counts as unread, so the first one is.
            return min(ready, key=lambda t: t.read_at if now - t.read_at <= self.STALE_SECONDS else float("-inf"))

    def _known(self, now: float) -> LoadSignals | None:
        known = [t.signals for t in self._tracked
                 if t.signals is not None and now - t.read_at <= self.STALE_SECONDS]
        if not known:
            return None
        merged = known[0]
        for signals in known[1:]:
            merged = merged.merged(signals)
        return merged

    def _drop_stale(self, now: float) -> None:
        if self._known(now) is None:
            self._forget()

    def _forget(self) -> None:
        self._pressures, self._smoothed_at, self._reading = {}, None, UNKNOWN_LOAD

    def _smooth(self, settings: AdaptiveSettings, now: float) -> None:
        signals = self._known(now)
        fresh = self._policy.pressures(signals, settings) if signals is not None else {}
        if signals is None or not fresh:
            self._forget()
            return
        elapsed = 0.0 if self._smoothed_at is None else now - self._smoothed_at
        weight = 1 - math.exp(-elapsed / self.SMOOTHING_SECONDS)
        # A cause seen for the first time counts in full; one no longer known is gone.
        self._pressures = {cause: value if cause not in self._pressures else
                           self._pressures[cause] + (value - self._pressures[cause]) * weight
                           for cause, value in fresh.items()}
        self._smoothed_at = now
        self._reading = replace(self._reading, signals=signals, measured_at=self._clock.now())

    def _evaluate(self, settings: AdaptiveSettings, *, settled: bool) -> None:
        """Level and multiplier from the smoothed pressures. ``settled``: hold small changes back."""
        self._settings = settings
        if not self._pressures:
            return
        cause = max(self._pressures, key=lambda name: self._pressures[name])
        pressure = self._pressures[cause]
        before = self._reading if self._reading.available and settled else None
        multiplier = self._policy.multiplier(pressure, settings)
        at_an_end = multiplier in (settings.floor, 1.0, settings.ceiling)
        if before is not None and not at_an_end and abs(multiplier - before.multiplier) < self.STEP:
            multiplier = before.multiplier
        self._reading = replace(
            self._reading, available=True, pressure=pressure, cause=cause, multiplier=multiplier,
            level=self._policy.level(pressure, settings, before.level if before is not None else None))


def _read(source: LoadSource) -> LoadSignals | None:
    try:
        return source.read_load()
    except Exception as exc:  # noqa: BLE001 - limits must keep working without their load signal
        log.warning("load_source_unavailable", source=type(source).__name__, error=str(exc)[:200])
        return None
