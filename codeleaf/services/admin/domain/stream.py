"""One newest-first stream out of several event sources, with an exact page position.

Sources only promise "newest first, at or before this moment". A position is
therefore a moment plus the ids already shown at that moment, which stays
exact when many events share a timestamp or live in different collections.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any

SOURCES = ("admin", "auth", "platform")
#: More events than this at one instant (a millisecond) are not told apart; keeps cursors small.
MAX_SHOWN = 200


@dataclass(frozen=True)
class EventQuestion:
    """What to look for. Empty means any; ``action`` ending in "." means the whole group ("user.")."""

    source: str = ""
    actor: str = ""      # an administrator's e-mail, or an account id
    action: str = ""
    target: str = ""     # an account id, a room number, a job id, a switch...
    outcome: str = ""    # "success" | "failed" | "denied"
    since: datetime | None = None
    until: datetime | None = None

    def up_to(self, moment: datetime | None) -> EventQuestion:
        if moment is None or (self.until and self.until <= moment):
            return self
        return replace(self, until=moment)


@dataclass(frozen=True)
class Position:
    before: datetime | None = None
    shown: tuple[str, ...] = ()


@dataclass(frozen=True)
class EventPage:
    items: list[dict[str, Any]] = field(default_factory=list)
    next: Position | None = None


def page_of(sources: Sequence[Sequence[Mapping[str, Any]]], position: Position, limit: int) -> EventPage:
    """The next ``limit`` events. Each source must hold at least ``limit + len(shown) + 1`` when it has them.

    Events need an ``id`` that is unique across sources and an aware ``at``.
    """
    shown = set(position.shown)
    rows = [dict(row) for source in sources for row in source if row["id"] not in shown]
    rows.sort(key=lambda row: (row["at"], row["id"]), reverse=True)
    items = rows[:limit]
    if len(rows) <= limit:
        return EventPage(items)
    last = items[-1]["at"]
    here = [row["id"] for row in items if row["at"] == last]
    if last == position.before:
        here = [*position.shown, *here]
    return EventPage(items, Position(last, tuple(here[-MAX_SHOWN:])))
