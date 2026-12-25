"""Automatic start times."""

from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any

from codeleaf.common.clock import utc_from_timestamp
from codeleaf.common.errors import ValidationFailed

MIN_LEAD_SECONDS = 60
MAX_AHEAD_SECONDS = 90 * 24 * 60 * 60
_MILLISECONDS_THRESHOLD = 10**11


@dataclass(frozen=True)
class Schedule:
    """When the exam starts by itself. Only a *confirmed* schedule auto-starts:
    the mentor confirms once the paper is ready, and editing the paper
    withdraws the confirmation."""

    start_at: datetime
    confirmed: bool = False
    tz_offset_minutes: int = 0
    tz_label: str = "UTC"

    def is_due(self, now: datetime) -> bool:
        return self.start_at <= now

    def unconfirmed(self) -> Schedule:
        return replace(self, confirmed=False)


class SchedulePolicy:
    @staticmethod
    def parse_start(raw: Any, now: datetime) -> datetime | None:
        """A valid start time from epoch seconds/milliseconds or ISO-8601, or None to clear."""
        if raw in (None, "", 0, "0"):
            return None
        if isinstance(raw, datetime):
            start = raw
        elif isinstance(raw, str) and not _is_number(raw):
            try:
                start = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            except ValueError as exc:
                raise ValidationFailed("Scheduled start time is invalid") from exc
        else:
            try:
                seconds = float(raw)
            except (TypeError, ValueError) as exc:
                raise ValidationFailed("Scheduled start time is invalid") from exc
            if seconds > _MILLISECONDS_THRESHOLD:
                seconds /= 1000.0
            start = utc_from_timestamp(int(seconds))
        if start.tzinfo is None:
            raise ValidationFailed("Scheduled start time needs a time zone")
        start = utc_from_timestamp(int(start.timestamp()))
        lead = (start - now).total_seconds()
        if lead < MIN_LEAD_SECONDS:
            raise ValidationFailed("Scheduled start time must be at least a minute in the future")
        if lead > MAX_AHEAD_SECONDS:
            raise ValidationFailed("Scheduled start time must be within the next 90 days")
        return start

    @staticmethod
    def tz_offset(raw: Any) -> int:
        try:
            return max(-14 * 60, min(int(raw or 0), 14 * 60))
        except (TypeError, ValueError):
            return 0

    @staticmethod
    def tz_label(raw: Any) -> str:
        return str(raw or "UTC").strip()[:64] or "UTC"


def _is_number(text: str) -> bool:
    try:
        float(text)
        return True
    except ValueError:
        return False
