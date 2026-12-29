"""Platform events in the admin service's own database.

``platform_events``  {at, action, target, actorId, details, expireAt (TTL 30 d)}
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

from pymongo import ASCENDING, DESCENDING
from pymongo.database import Database

from codeleaf.common.persistence.mongo import LazyIndexes, unacknowledged
from codeleaf.services.admin.domain.stream import EventQuestion
from codeleaf.services.admin.infrastructure.mongo_store import event_query


class MongoPlatformEventLog:
    RETENTION = timedelta(days=30)

    def __init__(self, db: Database) -> None:
        self._events = db["platform_events"]
        self._fast = unacknowledged(self._events)   # an exam never waits for its log line
        self._indexes = LazyIndexes(self._events, ttl=True, indexes=[
            ([("at", DESCENDING)], {"name": "time"}),
            ([("target", ASCENDING), ("at", DESCENDING)], {"name": "target_time"}),
            ([("actorId", ASCENDING), ("at", DESCENDING)], {"name": "actor_time"}),
            ([("action", ASCENDING), ("at", DESCENDING)], {"name": "action_time"})])

    def append(self, *, action: str, target: str, actor_id: str, at: datetime, details: Mapping[str, Any]) -> None:
        self._indexes.ensure()
        self._fast.insert_one({"at": at, "action": action, "target": target, "actorId": actor_id,
                               "details": dict(details), "expireAt": at + self.RETENTION})

    def search(self, question: EventQuestion, *, limit: int) -> list[dict[str, Any]]:
        rows = self._events.find(event_query(question, at="at", actor="actorId")) \
            .sort([("at", DESCENDING), ("_id", DESCENDING)]).limit(limit)
        return [{"id": str(r["_id"]), "at": r["at"], "action": r.get("action", ""), "target": r.get("target", ""),
                 "actorId": r.get("actorId", ""), "details": r.get("details") or {}} for r in rows]
