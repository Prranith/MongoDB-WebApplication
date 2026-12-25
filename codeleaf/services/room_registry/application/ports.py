"""What the room-registry use cases need from the outside world."""

from __future__ import annotations

from datetime import datetime
from typing import Protocol

from codeleaf.services.room_registry.domain.model import Hold


class RoomNumberSource(Protocol):
    """Randomness, injected so allocation is testable."""

    def next(self) -> str: ...


class HoldStore(Protocol):
    def insert(self, hold: Hold, *, now: datetime) -> bool:
        """Atomically store ``hold``; False when a live hold already has the number.

        A hold that has expired but not yet been swept by the TTL monitor
        does not block the insert.
        """

    def get(self, room_id: str) -> Hold | None: ...

    def is_held(self, room_id: str, *, now: datetime) -> bool: ...

    def consume(self, hold: Hold, *, now: datetime) -> bool:
        """Delete ``hold`` if it is still stored unchanged and live; True when deleted."""
