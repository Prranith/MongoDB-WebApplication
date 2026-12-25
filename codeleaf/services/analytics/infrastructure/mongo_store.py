"""Analytics counters in MongoDB, used when Upstash is not configured.

:func:`prepare_analytics` creates the indexes once from the composition root,
so building the adapter does no database work.
"""

from __future__ import annotations

from datetime import timedelta

from pymongo import ReturnDocument
from pymongo.database import Database

from codeleaf.common.clock import utc_from_timestamp
from codeleaf.common.persistence.mongo import ensure_index, ensure_ttl_index
from codeleaf.services.analytics.domain.model import AnalyticsSnapshot, ClientId, Counter

_TOTALS_ID = "totals"


def prepare_analytics(db: Database) -> Database:
    """Create the ``visitors`` TTL and ``last_seen`` indexes (idempotent) and return the database."""
    visitors = db["visitors"]
    ensure_ttl_index(visitors)
    ensure_index(visitors, [("lastSeen", -1)], name="last_seen")
    return db


class MongoAnalyticsStore:
    """``counters``: one totals document. ``visitors``: one document per client.

    Visitor documents carry ``lastSeen`` (indexed for the active count) and
    expire after a year of inactivity so the collection cannot grow forever.
    """

    VISITOR_RETENTION = timedelta(days=365)

    def __init__(self, db: Database) -> None:
        self._counters = db["counters"]
        self._visitors = db["visitors"]

    def record_visit(self, client: ClientId, at: float) -> None:
        self.increment(Counter.LAUNCHES)
        self._touch(client, at)

    def mark_active(self, client: ClientId, at: float) -> None:
        self._touch(client, at)

    def increment(self, counter: Counter, by: int = 1) -> None:
        self._counters.update_one({"_id": _TOTALS_ID}, {"$inc": {counter.value: by}}, upsert=True)

    def increment_collection(self, collection: str) -> None:
        self._counters.update_one({"_id": _TOTALS_ID}, {"$inc": {f"collections.{collection}": 1}}, upsert=True)

    def snapshot(self, *, active_since: float) -> AnalyticsSnapshot:
        totals = self._counters.find_one({"_id": _TOTALS_ID}) or {}
        return AnalyticsSnapshot(
            launches=int(totals.get(Counter.LAUNCHES.value, 0)),
            unique_visitors=self._visitors.count_documents({}),
            active_users=self._visitors.count_documents({"lastSeen": {"$gte": utc_from_timestamp(active_since)}}),
            queries=int(totals.get(Counter.QUERIES.value, 0)),
            schema_views=int(totals.get(Counter.SCHEMA_VIEWS.value, 0)),
            collection_views={k: int(v) for k, v in (totals.get("collections") or {}).items()},
        )

    def _touch(self, client: ClientId, at: float) -> None:
        seen = utc_from_timestamp(at)
        self._visitors.find_one_and_update(
            {"_id": client.value},
            {"$set": {"lastSeen": seen, "expireAt": seen + self.VISITOR_RETENTION},
             "$setOnInsert": {"firstSeen": seen}},
            upsert=True, return_document=ReturnDocument.AFTER)
