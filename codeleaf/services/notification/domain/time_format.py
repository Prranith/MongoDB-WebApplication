"""Showing instants in the mentor's time zone (a fixed offset plus a label)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC as UTC_TZ
from datetime import datetime, timedelta, timezone

MAX_OFFSET_MINUTES = 14 * 60


@dataclass(frozen=True)
class Zone:
    offset_minutes: int = 0
    label: str = ""

    @classmethod
    def of(cls, offset_minutes: int | None, label: str | None = "") -> Zone:
        try:
            offset = max(-MAX_OFFSET_MINUTES, min(MAX_OFFSET_MINUTES, int(offset_minutes or 0)))
        except (TypeError, ValueError):
            offset = 0
        return cls(offset, (label or "").strip()[:12])

    @property
    def tzinfo(self) -> timezone:
        return timezone(timedelta(minutes=self.offset_minutes))

    @property
    def name(self) -> str:
        sign = "+" if self.offset_minutes >= 0 else "-"
        hours, minutes = divmod(abs(self.offset_minutes), 60)
        utc_name = f"UTC{sign}{hours:02d}:{minutes:02d}"
        if self.label and self.label not in utc_name and self.label != "UTC":
            return f"{self.label} ({utc_name})"
        return utc_name


UTC = Zone()


def format_when(moment: datetime, zone: Zone = UTC) -> str:
    """``Mon, 05 Jan 2026 · 9:30 AM IST (UTC+05:30)``."""
    local = moment.astimezone(zone.tzinfo)
    hour = local.strftime("%I").lstrip("0") or "12"
    return f"{local.strftime('%a, %d %b %Y')} · {hour}:{local.strftime('%M %p')} {zone.name}"


def utc_stamp(moment: datetime) -> str:
    """iCalendar / Google Calendar UTC form: ``20260105T040000Z``."""
    return moment.astimezone(UTC_TZ).strftime("%Y%m%dT%H%M%SZ")
