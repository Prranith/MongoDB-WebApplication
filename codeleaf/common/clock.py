"""Time as an injectable dependency, so time-based rules are testable."""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Protocol


class Clock(Protocol):
    def now(self) -> datetime:
        """Current time as an aware UTC datetime."""

    def timestamp(self) -> float:
        """Current time as UNIX seconds."""

    def monotonic(self) -> float:
        """Monotonic seconds for measuring durations."""


class SystemClock:
    def now(self) -> datetime:
        return datetime.now(UTC)

    def timestamp(self) -> float:
        return time.time()

    def monotonic(self) -> float:
        return time.monotonic()


class FrozenClock:
    """A clock that only moves when told to. For tests."""

    def __init__(self, start: float | None = None) -> None:
        # Defaults to the real current time so TTL indexes (which mongomock
        # enforces against the wall clock) do not delete fresh test data.
        self._now = time.time() if start is None else start
        self._mono = 0.0

    def now(self) -> datetime:
        return datetime.fromtimestamp(self._now, UTC)

    def timestamp(self) -> float:
        return self._now

    def monotonic(self) -> float:
        return self._mono

    def advance(self, seconds: float) -> None:
        self._now += seconds
        self._mono += seconds


def utc_from_timestamp(seconds: float) -> datetime:
    return datetime.fromtimestamp(seconds, UTC)


def as_utc(moment: datetime | None) -> datetime | None:
    """``moment`` with a naive value read as UTC; aware values are returned unchanged.

    MongoDB hands back naive datetimes unless the client is ``tz_aware``, so
    every reader of stored times goes through this one rule.
    """
    if moment is None:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def iso(moment: datetime | None) -> str | None:
    """ISO-8601 with a trailing Z, or None."""
    moment = as_utc(moment)
    if moment is None:
        return None
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")
