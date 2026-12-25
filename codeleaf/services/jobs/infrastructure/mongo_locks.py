"""Serial-key locks in MongoDB: one document per held key, with a lease."""

from __future__ import annotations

from datetime import datetime

from pymongo import ASCENDING
from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError

from codeleaf.common.persistence.mongo import LazyIndexes
from codeleaf.services.jobs.infrastructure.errors import store_call


class MongoSerialLocks:
    """``{_id: key, owner, leaseUntil}``. A lock whose lease has passed is free
    (and is eventually removed by the TTL index)."""

    def __init__(self, collection: Collection) -> None:
        self._collection = collection
        self._indexes = LazyIndexes(collection, indexes=[
            ([("leaseUntil", ASCENDING)], {"name": "leaseUntil_ttl", "expireAfterSeconds": 0}),
        ])

    @store_call
    def acquire(self, key: str, *, owner: str, now: datetime, lease_until: datetime) -> bool:
        self._indexes.ensure()
        try:
            self._collection.find_one_and_update(
                {"_id": key, "leaseUntil": {"$lt": now}},
                {"$set": {"owner": owner, "leaseUntil": lease_until}},
                upsert=True,
            )
            return True
        except DuplicateKeyError:  # held by someone else, lease still live
            return False

    @store_call
    def renew(self, key: str, *, owner: str, lease_until: datetime) -> bool:
        result = self._collection.update_one({"_id": key, "owner": owner}, {"$set": {"leaseUntil": lease_until}})
        return result.matched_count == 1

    @store_call
    def release(self, key: str, *, owner: str) -> None:
        self._collection.delete_one({"_id": key, "owner": owner})
