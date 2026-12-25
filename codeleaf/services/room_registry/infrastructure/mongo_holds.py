"""Reservations in MongoDB: ``reservations`` {_id: roomId, kind, tokenHash, createdAt, expiresAt (TTL)}.

The unique ``_id`` makes a reservation an atomic claim: two creators racing
for one number cannot both insert it.
"""

from __future__ import annotations

from datetime import datetime

from pymongo.database import Database
from pymongo.errors import DuplicateKeyError

from codeleaf.common.clock import as_utc
from codeleaf.common.persistence.mongo import ensure_ttl_index
from codeleaf.contracts.room_ids import RoomKind
from codeleaf.services.room_registry.domain.model import Hold


class MongoHoldStore:
    def __init__(self, db: Database) -> None:
        self._reservations = db["reservations"]
        ensure_ttl_index(self._reservations, "expiresAt")

    def insert(self, hold: Hold, *, now: datetime) -> bool:
        document = {"_id": hold.room_id, "kind": hold.kind.value, "tokenHash": hold.token_hash,
                    "createdAt": now, "expiresAt": hold.expires_at}
        for _ in range(2):
            try:
                self._reservations.insert_one(document)
                return True
            except DuplicateKeyError:
                # An expired hold the TTL monitor has not removed yet is free.
                if self._reservations.delete_one({"_id": hold.room_id, "expiresAt": {"$lte": now}}).deleted_count != 1:
                    return False
        return False

    def get(self, room_id: str) -> Hold | None:
        doc = self._reservations.find_one({"_id": room_id})
        if doc is None:
            return None
        try:
            kind = RoomKind(doc.get("kind"))
        except ValueError:
            return None
        return Hold(room_id=doc["_id"], kind=kind, token_hash=str(doc.get("tokenHash", "")),
                    expires_at=as_utc(doc["expiresAt"]))

    def is_held(self, room_id: str, *, now: datetime) -> bool:
        return self._reservations.count_documents({"_id": room_id, "expiresAt": {"$gt": now}}, limit=1) > 0

    def consume(self, hold: Hold, *, now: datetime) -> bool:
        result = self._reservations.delete_one({"_id": hold.room_id, "kind": hold.kind.value,
                                                "tokenHash": hold.token_hash, "expiresAt": {"$gt": now}})
        return result.deleted_count == 1


