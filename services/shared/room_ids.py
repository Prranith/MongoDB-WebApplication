"""Zoom-style room IDs shared by exams and meetings.

An ID is 11 digits, shown in groups as ``123 4567 8901`` and stored without
spaces. One ID space covers both exams and meetings, so an invite link
(``/j/<id>``) identifies the room on its own.

When a create form opens, the server *reserves* a free ID (an atomic insert
into ``room_id_reservations``) and streams progress while it searches. The
reservation is short-lived (TTL) and is redeemed with its token when the room
is created, so the ID shown on the form is guaranteed to become the room's ID.
"""

from __future__ import annotations

import re
import secrets
import threading
import time
from typing import Callable, Optional, Tuple

from pymongo.errors import DuplicateKeyError

from services.shared import retention

ID_DIGITS = 11
PATTERN = re.compile(r"^[1-9]\d{10}$")
# Rooms created before the switch keep working until they expire.
LEGACY_PATTERN = re.compile(r"^(MNG-[A-Z0-9]{3}|MTG-[A-Z0-9]{4,12})$")
RESERVATIONS = "room_id_reservations"
RESERVATION_SECONDS = 30 * 60
ATTEMPTS = 500

EXAM_COLLECTION = "rooms"
MEETING_COLLECTION = "meeting_rooms"

_memory_lock = threading.Lock()
_memory_reservations: dict = {}  # used only when no database is available


def normalize(value) -> str:
    """Canonical form of a room ID typed or pasted by a person.

    ``123 4567 8901``, ``123-4567-8901`` and ``12345678901`` are the same
    room; legacy IDs (``MNG-4X9``) are upper-cased.
    """
    text = str(value or "").strip().upper()
    if text.startswith("ROOM:"):
        text = text[5:]
    if text and re.fullmatch(r"[\d\s\-.]+", text):
        return re.sub(r"\D", "", text)
    return text


def is_valid(room_id: str) -> bool:
    room_id = normalize(room_id)
    return bool(PATTERN.match(room_id) or LEGACY_PATTERN.match(room_id))


def display(room_id: str) -> str:
    """``12345678901`` → ``123 4567 8901`` (other IDs unchanged)."""
    room_id = normalize(room_id)
    if PATTERN.match(room_id):
        return f"{room_id[:3]} {room_id[3:7]} {room_id[7:]}"
    return room_id


def random_id() -> str:
    first = str(secrets.randbelow(9) + 1)
    return first + "".join(str(secrets.randbelow(10)) for _ in range(ID_DIGITS - 1))


def _db():
    from services.shared.redis_client import get_exam_db

    return get_exam_db()


def _taken(db, candidate: str) -> bool:
    for name in (EXAM_COLLECTION, MEETING_COLLECTION, RESERVATIONS):
        if db[name].count_documents({"_id": candidate}, limit=1):
            return True
    return False


def kind_of(room_id: str, db=None) -> str:
    """``"exam"``, ``"meeting"`` or ``""`` (no such room)."""
    room_id = normalize(room_id)
    if not is_valid(room_id):
        return ""
    db = db if db is not None else _db()
    if db is None:
        return ""
    if db[EXAM_COLLECTION].count_documents({"_id": room_id}, limit=1):
        return "exam"
    if db[MEETING_COLLECTION].count_documents({"_id": room_id}, limit=1):
        return "meeting"
    return ""


def reserve(kind: str, on_attempt: Optional[Callable[[int, str, bool], None]] = None, db=None) -> Tuple[str, str]:
    """Find a free ID and hold it for ``RESERVATION_SECONDS``.

    Keeps drawing random IDs until one is free in every room collection and
    the reservation insert (atomic on ``_id``) succeeds. ``on_attempt`` is
    called as ``(attempt, candidate, accepted)`` so callers can stream it.
    Returns ``(room_id, token)``.
    """
    db = db if db is not None else _db()
    token = secrets.token_urlsafe(16)
    for attempt in range(1, ATTEMPTS + 1):
        candidate = random_id()
        if db is None:
            with _memory_lock:
                accepted = candidate not in _memory_reservations
                if accepted:
                    _memory_reservations[candidate] = (token, time.time() + RESERVATION_SECONDS)
        else:
            accepted = False
            if not _taken(db, candidate):
                try:
                    db[RESERVATIONS].insert_one({
                        "_id": candidate,
                        "kind": str(kind or ""),
                        "token": token,
                        "createdAt": int(time.time()),
                        "expireAt": retention.expires_at_seconds(RESERVATION_SECONDS),
                    })
                    accepted = True
                except DuplicateKeyError:
                    accepted = False
        if on_attempt:
            on_attempt(attempt, candidate, accepted)
        if accepted:
            return candidate, token
    raise RuntimeError("No room IDs are available right now; please try again shortly.")


def redeem(room_id: str, token: str, db=None) -> bool:
    """Consume a reservation; True when ``token`` matches an unexpired hold."""
    room_id = normalize(room_id)
    token = str(token or "")
    if not room_id or not token:
        return False
    db = db if db is not None else _db()
    if db is None:
        with _memory_lock:
            held = _memory_reservations.get(room_id)
            if held and held[0] == token and held[1] > time.time():
                del _memory_reservations[room_id]
                return True
        return False
    result = db[RESERVATIONS].delete_one({"_id": room_id, "token": token})
    return result.deleted_count == 1


def allocate(kind: str, requested_id: str = "", token: str = "", db=None):
    """IDs to try when creating a room, best first.

    Yields the reserved ``requested_id`` when its token is valid, then freshly
    reserved IDs. The caller's insert stays the final authority.
    """
    db = db if db is not None else _db()
    requested_id = normalize(requested_id)
    if requested_id and redeem(requested_id, token, db=db):
        yield requested_id
    for _ in range(ATTEMPTS):
        candidate, held = reserve(kind, db=db)
        redeem(candidate, held, db=db)
        yield candidate
