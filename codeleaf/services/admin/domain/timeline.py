"""Time-ordered pages ("show older") over rows that carry a timestamp.

Rows from other services may carry timestamps as datetimes or ISO strings.
They are always compared as aware datetimes, never as strings (the old
console compared ISO strings, which breaks across formats and offsets).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

#: Creation-time keys of exam, meeting and job rows. Must match the collaborators' sort key.
CREATED_AT_KEYS: tuple[str, ...] = ("createdAt", "created_at")


def parse_moment(value: Any) -> datetime | None:
    """An aware UTC datetime from a datetime or ISO-8601 string, else None."""
    if isinstance(value, datetime):
        moment = value
    elif isinstance(value, str) and value.strip():
        try:
            moment = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC)


def moment_of(row: Mapping[str, Any], keys: Sequence[str]) -> datetime | None:
    """The first parseable timestamp among ``keys`` in ``row``."""
    for key in keys:
        moment = parse_moment(row.get(key))
        if moment is not None:
            return moment
    return None


@dataclass(frozen=True)
class TimePage:
    """A page of newest-first rows and where the next (older) page starts.

    ``next_id`` is set for sources that order by ``(time, id)``: the next page
    then starts strictly after that row, so rows sharing a timestamp are never
    skipped or repeated.
    """

    items: list[dict[str, Any]] = field(default_factory=list)
    next_before: datetime | None = None
    next_id: str | None = None

    @classmethod
    def from_overfetch(cls, rows: Sequence[Mapping[str, Any]], limit: int, keys: Sequence[str], *,
                       id_key: str | None = None) -> TimePage:
        """Build a page from ``limit + 1`` fetched rows: the extra row only signals more."""
        items = [dict(row) for row in rows[:limit]]
        has_more = len(rows) > limit
        last = items[-1] if has_more and items else None
        next_before = moment_of(last, keys) if last else None
        next_id = str(last.get(id_key) or "") or None if last and id_key else None
        return cls(items=items, next_before=next_before, next_id=next_id if next_before else None)


def merge_newest_first(sources: Sequence[Sequence[Mapping[str, Any]]], keys: Sequence[str],
                       limit: int) -> list[dict[str, Any]]:
    """The newest ``limit`` rows of several newest-first lists (e.g. one per status filter)."""
    rows = [dict(row) for source in sources for row in source]
    floor = datetime.min.replace(tzinfo=UTC)
    rows.sort(key=lambda row: moment_of(row, keys) or floor, reverse=True)
    return rows[:limit]
