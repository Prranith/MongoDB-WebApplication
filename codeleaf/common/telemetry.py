"""Request telemetry: one compact record per API request.

Records go to a capped-lifetime Mongo collection with unacknowledged writes,
so recording never slows a request down. The admin console reads summaries
through :class:`RequestLog`.

Paging is keyset-based on ``(at, _id)``: many requests share a timestamp, so
a cursor made of the time alone would skip or repeat rows at page edges.
"""

from __future__ import annotations

import os
import re
import socket
from collections.abc import Iterable
from datetime import datetime, timedelta
from typing import Any, Protocol

from bson import ObjectId
from bson.errors import InvalidId
from pymongo import DESCENDING
from pymongo.collection import Collection

from codeleaf.common.clock import Clock, SystemClock
from codeleaf.common.persistence.mongo import LazyIndexes, Outage, unacknowledged
from codeleaf.common.request_stats import REFUSAL_PATTERN, failure_groups, summarize

#: Which deployment wrote a log row or heartbeat. ``CODELEAF_PROJECT`` names the Vercel project when the
#: platform is split across several (deploy/<project>/api/index.py sets it), so rows stay attributable.
INSTANCE_ID = ":".join(filter(None, (os.getenv("CODELEAF_PROJECT", "").strip(), socket.gethostname(),
                                     str(os.getpid()))))
ERROR_MAX = 300


class RequestRecorder(Protocol):
    def record(self, *, method: str, path: str, route: str, status: int, duration_ms: float,
               subject: str, correlation_id: str, error: str = "") -> None: ...


class FanOutRecorder:
    """Sends every record to several recorders; one failing never affects the others."""

    def __init__(self, *recorders: RequestRecorder) -> None:
        self._recorders = recorders

    def record(self, **fields: Any) -> None:
        for recorder in self._recorders:
            try:
                recorder.record(**fields)
            except Exception:  # noqa: BLE001 - telemetry must never fail a request
                pass


class RequestLog:
    """``routine`` names the calls pages repeat by themselves (``"GET /api/v1/exams/{exam_id}/status"``). Their
    successful rows are nearly all of the traffic, so they are kept for ``ROUTINE_RETENTION`` only: a long exam
    cannot fill the small platform cluster with them. Counts over a longer time leave them out from the start;
    otherwise the same hours would show fewer requests, and a higher error rate, once those rows are gone."""

    RETENTION = timedelta(days=7)
    ROUTINE_RETENTION = timedelta(hours=1)
    #: Most rows a summary scans; beyond it the summary covers the newest rows and says so.
    SCAN_LIMIT = 100_000
    _SUMMARY_FIELDS = {"_id": 0, "at": 1, "status": 1, "ms": 1, "route": 1, "method": 1, "subject": 1,
                       "error": 1}

    def __init__(self, collection: Collection, clock: Clock | None = None, *,
                 routine: Iterable[str] = (), outage: Outage | None = None) -> None:
        self._routine = frozenset(routine)
        self._collection = collection
        self._fast = unacknowledged(collection)
        self._clock = clock or SystemClock()
        self._outage = outage or Outage(self._clock)
        self._indexes = LazyIndexes(collection, ttl=True, indexes=[
            ([("at", DESCENDING)], {"name": "at_desc"}),
            ([("at", DESCENDING), ("_id", DESCENDING)], {"name": "at_id_desc"}),
            ([("subject", 1), ("at", DESCENDING)], {"name": "subject_at"}),
            ([("status", 1), ("at", DESCENDING)], {"name": "status_at"}),
        ])

    def record(self, *, method: str, path: str, route: str, status: int, duration_ms: float,
               subject: str, correlation_id: str, error: str = "") -> None:
        if self._outage.skip():
            return
        now = self._clock.now()
        kept = self.ROUTINE_RETENTION if status < 400 and f"{method} {route}" in self._routine else self.RETENTION
        doc = {"at": now, "method": method, "path": path[:300], "route": route, "status": status,
               "ms": round(duration_ms, 1), "subject": subject, "cid": correlation_id,
               "instance": INSTANCE_ID, "expireAt": now + kept}
        if error:
            doc["error"] = str(error)[:ERROR_MAX]
        try:
            with self._outage.watch():
                self._indexes.ensure()
                self._fast.insert_one(doc)
        except Exception:  # noqa: BLE001 - telemetry must never fail a request
            pass

    # Queries used by the admin console ---------------------------------
    def summary(self, window_seconds: int, *, bucket_seconds: int | None = None) -> dict[str, Any]:
        """Totals, latency, busiest and slowest routes, and a bucketed timeline for the window.

        ``routineIncluded`` says whether pages' own polling is counted (a window within ``ROUTINE_RETENTION``)."""
        now = self._clock.now()
        since = now - timedelta(seconds=window_seconds)
        query: dict[str, Any] = {"at": {"$gte": since}}
        whole = self._keeps_routine(since)
        if not whole and self._routine:
            query["$nor"] = [{"status": {"$lt": 400}, "method": method, "route": route}
                             for method, _, route in (call.partition(" ") for call in sorted(self._routine))]
        rows = list(self._collection.find(query, self._SUMMARY_FIELDS)
                    .sort("at", DESCENDING).limit(self.SCAN_LIMIT + 1))
        truncated = len(rows) > self.SCAN_LIMIT
        return {**summarize(rows[:self.SCAN_LIMIT], window_seconds=window_seconds, since=since, until=now,
                            bucket_seconds=bucket_seconds, truncated=truncated), "routineIncluded": whole}

    def failures(self, hours: int = 24, *, limit: int = 50) -> dict[str, Any]:
        """Failed requests (status >= 400) over the last ``hours``, grouped by caller and by route."""
        now = self._clock.now()
        since = now - timedelta(hours=hours)
        rows = list(self._collection.find({"at": {"$gte": since}, "status": {"$gte": 400}},
                                          self._SUMMARY_FIELDS)
                    .sort("at", DESCENDING).limit(self.SCAN_LIMIT + 1))
        groups = failure_groups(rows[:self.SCAN_LIMIT], limit=limit)
        return {"hours": hours, "since": since, "total": min(len(rows), self.SCAN_LIMIT),
                "truncated": len(rows) > self.SCAN_LIMIT, **groups}

    def recent(self, *, limit: int = 100, before: datetime | None = None, before_id: str | None = None,
               subject: str | None = None, path: str | None = None,
               min_status: int | None = None) -> list[dict[str, Any]]:
        """Newest first. ``before`` + ``before_id`` (from the last row's ``at`` and ``id``)
        continue exactly after that row, even when many rows share its timestamp. From
        ``min_status`` 500 on, refusals an administrator asked for are left out, as in the counters."""
        query: dict[str, Any] = {}
        if before is not None:
            oid = _object_id(before_id)
            query["$or"] = ([{"at": {"$lt": before}}, {"at": before, "_id": {"$lt": oid}}] if oid is not None
                            else [{"at": {"$lt": before}}])
        if subject:
            query["subject"] = subject
        if path:
            query["path"] = {"$regex": f"^{re.escape(path)}"}
        if min_status:
            query["status"] = {"$gte": min_status}
            if min_status >= 500:
                query["error"] = {"$not": {"$regex": REFUSAL_PATTERN}}
        cursor = self._collection.find(query, {"expireAt": 0}).sort([("at", DESCENDING), ("_id", DESCENDING)])
        return [_row(doc) for doc in cursor.limit(limit)]

    def subject_activity(self, subject: str, *, limit: int = 50) -> list[dict[str, Any]]:
        return self.recent(limit=limit, subject=subject)

    def subject_stats(self, subjects: Iterable[str], *, since: datetime) -> dict[str, dict[str, Any]]:
        """Per subject since ``since``: ``{"requests", "failures", "last"}`` (only subjects with rows).

        ``requests`` leaves routine calls out when ``since`` is further back than they are kept; ``last`` does not."""
        wanted = [s for s in dict.fromkeys(subjects) if s]
        if not wanted:
            return {}
        counted: Any = 1
        if not self._keeps_routine(since):
            counted = {"$cond": [{"$and": [{"$lt": ["$status", 400]}, {"$in": [
                {"$concat": ["$method", " ", "$route"]}, sorted(self._routine)]}]}, 0, 1]}
        rows = self._collection.aggregate([
            {"$match": {"subject": {"$in": wanted}, "at": {"$gte": since}}},
            {"$group": {"_id": "$subject", "requests": {"$sum": counted},
                        "failures": {"$sum": {"$cond": [{"$gte": ["$status", 400]}, 1, 0]}},
                        "last": {"$max": "$at"}}},
        ])
        return {row["_id"]: {"requests": int(row.get("requests", 0)), "failures": int(row.get("failures", 0)),
                             "last": row.get("last")} for row in rows}

    def _keeps_routine(self, since: datetime) -> bool:
        """Whether every routine row written after ``since`` is still there."""
        return self._clock.now() - since <= self.ROUTINE_RETENTION


def _row(doc: dict[str, Any]) -> dict[str, Any]:
    row = dict(doc)
    row["id"] = str(row.pop("_id", ""))
    return row


def _object_id(value: str | None) -> ObjectId | None:
    if not value:
        return None
    try:
        return ObjectId(value)
    except (InvalidId, TypeError):
        return None
