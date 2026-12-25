"""The shared room-number space used by exams and meetings.

Room numbers are 11 digits with no leading zero, shown as ``123 4567 8901``.
Exams and meetings draw from one space so a number identifies one room.
Provided by ``services.room_registry``.

The pure helpers (``normalize``, ``is_valid``, ``display``) are part of the
contract so every service parses room numbers the same way.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from typing import Protocol

_DIGITS = re.compile(r"^[1-9][0-9]{10}$")
_LEGACY = re.compile(r"^(MNG-[A-Z0-9]{3,12}|MTG-[A-Z0-9]{4,16})$")
_SEPARATORS = re.compile(r"[\s\-.]")


class RoomKind(str, Enum):
    EXAM = "exam"
    MEETING = "meeting"


def normalize(raw: str | None) -> str:
    """Canonical form: strips spaces, dashes, dots and a ``ROOM:`` prefix."""
    value = (raw or "").strip().upper()
    if value.startswith("ROOM:"):
        value = value[5:]
    if _LEGACY.match(value):
        return value
    return _SEPARATORS.sub("", value)


def is_valid(room_id: str) -> bool:
    return bool(_DIGITS.match(room_id) or _LEGACY.match(room_id))


def display(room_id: str) -> str:
    """``12345678901`` -> ``123 4567 8901``; other formats unchanged."""
    if _DIGITS.match(room_id):
        return f"{room_id[:3]} {room_id[3:7]} {room_id[7:]}"
    return room_id


@dataclass(frozen=True)
class Reservation:
    room_id: str
    display: str
    token: str
    kind: RoomKind
    expires_at: datetime


class RoomDirectory(Protocol):
    """Implemented by each room-owning service so the registry can tell
    whether a number is taken, without owning the rooms itself."""

    def room_exists(self, room_id: str) -> bool: ...


class RoomIdRegistry(Protocol):
    def register_directory(self, kind: RoomKind, directory: RoomDirectory) -> None: ...

    def reserve(self, kind: RoomKind) -> Reservation:
        """Hold an unused number (30 min) so a creator can share it before saving."""

    def redeem(self, kind: RoomKind, room_id: str, token: str) -> None:
        """Consume a reservation. Raises ``Conflict`` or ``ValidationFailed``."""

    def allocate(self, kind: RoomKind) -> str:
        """A fresh unused number, without a reservation."""

    def kind_of(self, room_id: str) -> RoomKind | None:
        """Which kind of room currently owns the number, if any."""
