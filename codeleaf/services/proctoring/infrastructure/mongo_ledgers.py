"""Ledgers in MongoDB.

``ledgers`` {_id "<room>:<sid>", room, sid, fullscreenExits, copyPasteAttempts,
tabSwitches, screenshots, focusLosses, screenShareStops, extraDisplays,
lastAt {<type>: datetime}, lastFlaggedAt, limitReported {<type>: bool}, expireAt (TTL)}
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from pymongo import ASCENDING
from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.proctoring.domain.model import Ledger, ViolationType

_COUNT_FIELDS: dict[ViolationType, str] = {
    ViolationType.FULLSCREEN_EXIT: "fullscreenExits",
    ViolationType.COPY_PASTE: "copyPasteAttempts",
    ViolationType.TAB_SWITCH: "tabSwitches",
    ViolationType.SCREENSHOT: "screenshots",
    ViolationType.FOCUS_LOST: "focusLosses",
    ViolationType.SCREEN_SHARE_STOPPED: "screenShareStops",
    ViolationType.EXTRA_DISPLAY: "extraDisplays",
}


class MongoLedgerStore:
    """Plays both proctoring storage roles, ``ViolationTally`` and ``LedgerRecords`` (Repository)."""

    def __init__(self, db: Database, *, retention: timedelta) -> None:
        self._ledgers = db["ledgers"]
        self._retention = retention
        ensure_ttl_index(self._ledgers)
        ensure_index(self._ledgers, [("room", ASCENDING), ("sid", ASCENDING)], name="room_sid")

    def count_once(self, room_id: str, student_id: str, violation: ViolationType, *, now: datetime,
                   window_seconds: float) -> bool:
        key = _key(room_id, student_id)
        stamp = f"lastAt.{violation.value}"
        # One conditional update is both the dedupe check and the count.
        result = self._ledgers.update_one(
            {"_id": key, "$or": [{stamp: {"$exists": False}},
                                 {stamp: {"$lte": now - timedelta(seconds=window_seconds)}}]},
            {"$inc": {_COUNT_FIELDS[violation]: 1},
             "$set": {stamp: now, "lastFlaggedAt": now, "expireAt": now + self._retention}})
        if result.matched_count == 1:
            return True
        # No match: either the ledger does not exist yet (create it with this
        # count) or this is a duplicate (the insert collides and is not counted).
        try:
            self._ledgers.insert_one({
                "_id": key, "room": room_id, "sid": student_id,
                **{name: (1 if kind is violation else 0) for kind, name in _COUNT_FIELDS.items()},
                "lastAt": {violation.value: now}, "lastFlaggedAt": now, "limitReported": {},
                "expireAt": now + self._retention,
            })
            return True
        except DuplicateKeyError:
            return False

    def get(self, room_id: str, student_id: str) -> Ledger | None:
        doc = self._ledgers.find_one({"_id": _key(room_id, student_id)})
        return _ledger(doc) if doc else None

    def many(self, room_id: str, student_ids: list[str]) -> dict[str, Ledger]:
        if not student_ids:
            return {}
        docs = self._ledgers.find({"_id": {"$in": [_key(room_id, sid) for sid in student_ids]}})
        return {doc["sid"]: _ledger(doc) for doc in docs}

    def page(self, room_id: str, *, after: str | None, limit: int) -> list[Ledger]:
        query: dict[str, Any] = {"room": room_id}
        if after:
            query["sid"] = {"$gt": after}
        return [_ledger(doc) for doc in self._ledgers.find(query).sort("sid", ASCENDING).limit(limit)]

    def claim_limit_report(self, room_id: str, student_id: str, violation: ViolationType) -> bool:
        flag = f"limitReported.{violation.value}"
        result = self._ledgers.update_one({"_id": _key(room_id, student_id), flag: {"$ne": True}},
                                          {"$set": {flag: True}})
        return result.modified_count == 1

    def reset(self, room_id: str, student_id: str) -> None:
        """Re-arm the limit announcements; the counts stay (a reinstated student
        at the limit is removed again by the next violation)."""
        self._ledgers.update_one({"_id": _key(room_id, student_id)}, {"$set": {"limitReported": {}}})

    def delete_room(self, room_id: str) -> int:
        return self._ledgers.delete_many({"room": room_id}).deleted_count


def _key(room_id: str, student_id: str) -> str:
    return f"{room_id}:{student_id}"


def _aware(value: Any) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def _ledger(doc: dict[str, Any]) -> Ledger:
    stamps = doc.get("lastAt") if isinstance(doc.get("lastAt"), dict) else {}
    last_at = {kind: when for kind in ViolationType if (when := _aware(stamps.get(kind.value))) is not None}
    return Ledger(student_id=str(doc.get("sid", "")),
                  counts={kind: int(doc.get(name) or 0) for kind, name in _COUNT_FIELDS.items()},
                  last_flagged_at=_aware(doc.get("lastFlaggedAt")), last_at=last_at)
