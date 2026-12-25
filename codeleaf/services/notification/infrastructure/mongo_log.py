"""``notification_log``: one document per (room, kind), ``_id = "<roomId>:<kind>"``.

``{roomId, kind, state: sending|sent|failed, eventKey, claimedAt, sentAt,
error, updatedAt, expireAt}``. Records expire after 30 days.

:func:`prepare_notification_log` creates the indexes once from the composition
root, so building the adapter does no database work.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from pymongo import ASCENDING
from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError

from codeleaf.common.clock import as_utc
from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.notification.domain.model import DeliveryRecord, DeliveryState, NotificationKind

RETENTION = timedelta(days=30)


def prepare_notification_log(collection: Collection) -> Collection:
    """Create the ``notification_log`` indexes (idempotent) and return the collection."""
    ensure_ttl_index(collection)
    ensure_index(collection, [("roomId", ASCENDING)], name="room")
    return collection


class MongoNotificationLog:
    def __init__(self, collection: Collection) -> None:
        self._log = collection

    def claim(self, room_id: str, kind: NotificationKind, event_key: str, now: datetime,
              stale_after_seconds: float) -> bool:
        key = _key(room_id, kind)
        claim = {"state": DeliveryState.SENDING.value, "eventKey": event_key, "claimedAt": now, "updatedAt": now,
                 "expireAt": now + RETENTION}
        try:
            self._log.insert_one({"_id": key, "roomId": room_id, "kind": kind.value, **claim})
            return True
        except DuplicateKeyError:
            pass
        reclaimable = {"_id": key, "$or": [
            {"state": DeliveryState.FAILED.value},
            {"state": DeliveryState.SENDING.value, "claimedAt": {"$lt": now - timedelta(seconds=stale_after_seconds)}},
            {"state": DeliveryState.SENT.value, "eventKey": {"$ne": event_key}},
        ]}
        return self._log.update_one(reclaimable, {"$set": claim}).modified_count == 1

    def mark_sent(self, room_id: str, kind: NotificationKind, event_key: str, now: datetime) -> None:
        self._upsert(room_id, kind, {"state": DeliveryState.SENT.value, "eventKey": event_key, "sentAt": now,
                                     "error": "", "updatedAt": now, "expireAt": now + RETENTION})

    def mark_failed(self, room_id: str, kind: NotificationKind, event_key: str, error: str, now: datetime) -> None:
        self._upsert(room_id, kind, {"state": DeliveryState.FAILED.value, "eventKey": event_key,
                                     "error": error[:300], "updatedAt": now, "expireAt": now + RETENTION})

    def statuses(self, room_id: str) -> dict[NotificationKind, DeliveryRecord]:
        records: dict[NotificationKind, DeliveryRecord] = {}
        for doc in self._log.find({"roomId": room_id}):
            try:
                kind = NotificationKind(doc.get("kind"))
                state = DeliveryState(doc.get("state"))
            except ValueError:
                continue
            records[kind] = DeliveryRecord(kind=kind, state=state, sent_at=as_utc(doc.get("sentAt")),
                                           error=str(doc.get("error") or ""), updated_at=as_utc(doc.get("updatedAt")))
        return records

    def _upsert(self, room_id: str, kind: NotificationKind, fields: dict[str, Any]) -> None:
        self._log.update_one({"_id": _key(room_id, kind)},
                             {"$set": {"roomId": room_id, "kind": kind.value, **fields}}, upsert=True)


def _key(room_id: str, kind: NotificationKind) -> str:
    return f"{room_id}:{kind.value}"

