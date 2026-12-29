"""Jobs in MongoDB: every state change is one atomic update.

One adapter per port (interface segregation): ``MongoJobStore`` (JobStore),
``MongoJobStats`` (JobStatsReader), ``MongoQueueActivity`` (QueueActivityReader) and
``MongoJobAdmin`` (JobAdminStore). They share one ``JobsCollection``, whose indexes are created lazily on first use,
so an unreachable database never blocks start-up (submissions then degrade to
inline runs). ``open_job_stores`` builds them over one collection.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from pymongo import ASCENDING, DESCENDING, ReturnDocument
from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError

from codeleaf.common.persistence.mongo import IndexSpec, LazyIndexes
from codeleaf.contracts.jobs import JobError, JobState
from codeleaf.services.jobs.application.ports import DuplicateJob, FinishedSummary
from codeleaf.services.jobs.domain.estimate import QueueActivity
from codeleaf.services.jobs.domain.model import RETENTION, Completion, Job
from codeleaf.services.jobs.infrastructure.documents import (
    completion_update,
    error_document,
    from_document,
    to_document,
)
from codeleaf.services.jobs.infrastructure.errors import store_call

QUEUED, RUNNING = JobState.QUEUED.value, JobState.RUNNING.value
FAILED, SUPERSEDED, DONE = JobState.FAILED.value, JobState.SUPERSEDED.value, JobState.DONE.value

#: Claim order: interactive before background, then oldest first.
CLAIM_ORDER = [("priority", ASCENDING), ("createdAt", ASCENDING), ("_id", ASCENDING)]
_LIST_PROJECTION = {"payload": 0, "result": 0}

#: Created on first use, so an unreachable database never blocks start-up.
JOB_INDEXES: tuple[IndexSpec, ...] = (
    ([("state", ASCENDING), ("availableAt", ASCENDING), *CLAIM_ORDER], {"name": "claim_order"}),
    ([("state", ASCENDING), ("leaseUntil", ASCENDING)], {"name": "leases"}),
    ([("supersedeScope", ASCENDING), ("state", ASCENDING)], {"name": "supersede"}),
    ([("state", ASCENDING), ("createdAt", DESCENDING)], {"name": "state_newest"}),
    ([("createdAt", DESCENDING)], {"name": "newest"}),
    ([("finishedAt", DESCENDING)], {"name": "recently_finished"}),
    ([("owner", ASCENDING), ("createdAt", DESCENDING)], {"name": "owner_newest"}),
    ([("key", ASCENDING)], {"name": "dedupe_key", "unique": True}),
)


class JobsCollection:
    """The ``jobs`` collection behind a once-only index guard, shared by the adapters."""

    def __init__(self, collection: Collection) -> None:
        self._collection = collection
        self._indexes = LazyIndexes(collection, ttl=True, indexes=JOB_INDEXES)

    def __call__(self) -> Collection:
        self._indexes.ensure()
        return self._collection

    @property
    def unprepared(self) -> Collection:
        """The collection without making sure of its indexes: for reads that must stay one round trip."""
        return self._collection


class _JobsAdapter:
    def __init__(self, jobs: JobsCollection) -> None:
        self._jobs = jobs


class MongoJobStore(_JobsAdapter):
    """``JobStore``: submit, claim, finish, release and renew jobs."""

    @store_call
    def insert(self, job: Job) -> None:
        try:
            self._jobs().insert_one(to_document(job))
        except DuplicateKeyError as exc:
            raise DuplicateJob(job.key) from exc

    @store_call
    def find(self, job_id: str) -> Job | None:
        doc = self._jobs().find_one({"_id": job_id})
        return from_document(doc) if doc else None

    @store_call
    def find_by_key(self, key: str) -> Job | None:
        doc = self._jobs().find_one({"key": key})
        return from_document(doc) if doc else None

    @store_call
    def supersede_older(self, newer: Job, *, now: datetime) -> int:
        result = self._jobs().update_many(
            {"supersedeScope": newer.supersede_scope, "state": QUEUED, "_id": {"$ne": newer.id},
             "createdAt": {"$lte": newer.created_at}},
            {"$set": {"state": SUPERSEDED, "supersededBy": newer.id, "finishedAt": now, "updatedAt": now,
                      "expireAt": now + RETENTION}},
        )
        return result.modified_count

    @store_call
    def count_running(self, *, now: datetime) -> int:
        return self._jobs().count_documents({"state": RUNNING, "leaseUntil": {"$gt": now}})

    @store_call
    def position(self, job: Job) -> int:
        return self._jobs().count_documents({"state": QUEUED, "$or": [
            {"priority": {"$lt": job.priority}},
            {"priority": job.priority, "createdAt": {"$lt": job.created_at}},
            {"priority": job.priority, "createdAt": job.created_at, "_id": {"$lt": job.id}},
        ]})

    @store_call
    def claim(self, *, worker: str, now: datetime, lease_until: datetime, job_id: str | None = None,
              exclude: Iterable[str] = ()) -> Job | None:
        filters: list[dict[str, Any]] = [{"$or": [
            {"state": QUEUED, "availableAt": {"$lte": now}},
            {"state": RUNNING, "leaseUntil": {"$lt": now}},  # its worker died
        ]}]
        excluded = list(exclude)
        if job_id is not None:
            filters.append({"_id": job_id})
        elif excluded:
            filters.append({"_id": {"$nin": excluded}})
        doc = self._jobs().find_one_and_update(
            {"$and": filters},
            {"$set": {"state": RUNNING, "worker": worker, "leaseUntil": lease_until, "startedAt": now,
                      "updatedAt": now},
             "$inc": {"attempts": 1}},
            sort=CLAIM_ORDER,
            return_document=ReturnDocument.AFTER,
        )
        return from_document(doc) if doc else None

    @store_call
    def finish(self, job_id: str, *, worker: str, completion: Completion) -> bool:
        result = self._jobs().update_one({"_id": job_id, "worker": worker, "state": RUNNING},
                                         completion_update(completion))
        return result.matched_count == 1

    @store_call
    def release(self, job_id: str, *, worker: str, now: datetime, available_at: datetime,
                refund_attempt: bool = False, last_error: str | None = None) -> bool:
        fields: dict[str, Any] = {"state": QUEUED, "availableAt": available_at, "leaseUntil": now, "updatedAt": now}
        if last_error is not None:
            fields["lastError"] = last_error
        update: dict[str, Any] = {"$set": fields}
        if refund_attempt:
            update["$inc"] = {"attempts": -1}
        result = self._jobs().update_one({"_id": job_id, "worker": worker, "state": RUNNING}, update)
        return result.matched_count == 1

    @store_call
    def renew(self, job_id: str, *, worker: str, lease_until: datetime) -> bool:
        result = self._jobs().update_one({"_id": job_id, "worker": worker, "state": RUNNING},
                                         {"$set": {"leaseUntil": lease_until}})
        return result.matched_count == 1


class MongoJobStats(_JobsAdapter):
    """``JobStatsReader``: counts and listings for the operations console."""

    @store_call
    def counts_by_state(self) -> dict[str, int]:
        rows = self._jobs().aggregate([{"$group": {"_id": "$state", "n": {"$sum": 1}}}])
        return {str(row["_id"]): int(row["n"]) for row in rows if row["_id"]}

    @store_call
    def active_by_kind(self) -> dict[str, dict[str, int]]:
        rows = self._jobs().aggregate([
            {"$match": {"state": {"$in": [QUEUED, RUNNING]}}},
            {"$group": {"_id": {"kind": "$kind", "state": "$state"}, "n": {"$sum": 1}}},
        ])
        by_kind: dict[str, dict[str, int]] = {}
        for row in rows:
            group = row["_id"] or {}
            by_kind.setdefault(group.get("kind") or "unknown", {})[group.get("state")] = int(row["n"])
        return by_kind

    @store_call
    def finished_since(self, since: datetime) -> list[FinishedSummary]:
        rows = self._jobs().aggregate([
            {"$match": {"finishedAt": {"$gte": since}, "state": {"$in": [DONE, FAILED]}}},
            {"$group": {"_id": {"kind": "$kind", "state": "$state"}, "n": {"$sum": 1},
                        "avgWait": {"$avg": "$waitMs"}, "maxWait": {"$max": "$waitMs"},
                        "avgRun": {"$avg": "$runMs"}, "maxRun": {"$max": "$runMs"}}},
        ])
        return [FinishedSummary(
            kind=(row["_id"] or {}).get("kind") or "unknown", state=(row["_id"] or {}).get("state") or "",
            count=int(row["n"]), avg_wait_ms=int(row.get("avgWait") or 0), max_wait_ms=int(row.get("maxWait") or 0),
            avg_run_ms=int(row.get("avgRun") or 0), max_run_ms=int(row.get("maxRun") or 0),
        ) for row in rows]

    @store_call
    def oldest_queued_at(self) -> datetime | None:
        doc = self._jobs().find_one({"state": QUEUED}, sort=[("createdAt", ASCENDING)])
        return from_document(doc).created_at if doc else None

    @store_call
    def recent(self, *, state: str | None, before: datetime | None, limit: int, room_id: str | None = None,
               owner: str | None = None) -> list[Job]:
        query: dict[str, Any] = {}
        if state:
            query["state"] = state
        if room_id:
            query["meta.roomId"] = room_id
        if owner:
            query["owner"] = owner
        if before is not None:
            query["createdAt"] = {"$lt": before}
        cursor = self._jobs().find(query, _LIST_PROJECTION).sort(
            [("createdAt", DESCENDING), ("_id", DESCENDING)]).limit(limit)
        return [from_document(doc) for doc in cursor]


class MongoQueueActivity(_JobsAdapter):
    """``QueueActivityReader``: one aggregate over the ``claim_order`` and ``recently_finished`` indexes."""

    MAX_TIME_MS = 800

    @store_call
    def activity(self, *, now: datetime, since: datetime) -> QueueActivity:
        dead = {"$and": [{"$eq": ["$state", RUNNING]}, {"$lte": ["$leaseUntil", now]}]}  # its worker is gone
        # Jobs run while their caller waits: an older one was left behind and takes no capacity.
        left = {"$and": [{"$eq": ["$state", QUEUED]}, {"$lt": ["$availableAt", since]}]}
        rows = {row["_id"]: row for row in self._jobs.unprepared.aggregate([
            {"$match": {"$or": [{"state": {"$in": [QUEUED, RUNNING]}}, {"finishedAt": {"$gte": since}}]}},
            {"$group": {"_id": "$state", "n": {"$sum": {"$cond": [{"$or": [dead, left]}, 0, 1]}},
                        "run": {"$avg": "$runMs"}, "wait": {"$avg": "$waitMs"}}},
        ], maxTimeMS=self.MAX_TIME_MS)}
        done = rows.get(DONE) or {}
        return QueueActivity(
            queued=int((rows.get(QUEUED) or {}).get("n", 0)), running=int((rows.get(RUNNING) or {}).get("n", 0)),
            average_run_ms=_whole(done.get("run")), average_wait_ms=_whole(done.get("wait")))


def _whole(value: float | None) -> int | None:
    return None if value is None else round(value)


class MongoJobAdmin(_JobsAdapter):
    """``JobAdminStore``: operator actions on waiting and finished jobs."""

    @store_call
    def requeue(self, job_id: str, *, now: datetime, actor: str) -> Job | None:
        doc = self._jobs().find_one_and_update(
            {"_id": job_id, "state": {"$in": [FAILED, SUPERSEDED]}},
            {"$set": {"state": QUEUED, "attempts": 0, "availableAt": now, "leaseUntil": now, "updatedAt": now,
                      "expireAt": now + RETENTION, "retriedBy": actor, "retriedAt": now},
             "$unset": {"error": "", "result": "", "supersededBy": "", "finishedAt": "", "startedAt": "",
                        "waitMs": "", "runMs": "", "worker": ""}},
            return_document=ReturnDocument.AFTER,
        )
        return from_document(doc) if doc else None

    @store_call
    def cancel(self, job_id: str, *, now: datetime, actor: str, error: JobError) -> Job | None:
        # No waitMs/runMs: a job that never ran must not count in the averages.
        doc = self._jobs().find_one_and_update(
            {"_id": job_id, "state": QUEUED},
            {"$set": {"state": FAILED, "error": error_document(error), "finishedAt": now, "updatedAt": now,
                      "expireAt": now + RETENTION, "cancelledBy": actor}},
            return_document=ReturnDocument.AFTER,
        )
        return from_document(doc) if doc else None

    @store_call
    def ids_in_state(self, state: str, *, kind: str | None, limit: int, newest_first: bool) -> list[str]:
        query = {"state": state, **({"kind": kind} if kind else {})}
        order = DESCENDING if newest_first else ASCENDING
        return [doc["_id"] for doc in self._jobs().find(query, {"_id": 1}).sort("createdAt", order).limit(limit)]

    @store_call
    def delete_finished(self, *, before: datetime, states: Iterable[str], limit: int) -> int:
        ended = [doc["_id"] for doc in self._jobs().find(
            {"finishedAt": {"$lt": before}, "state": {"$in": list(states)}}, {"_id": 1})
            .sort("finishedAt", ASCENDING).limit(limit)]
        if not ended:
            return 0
        # The state is checked again: a job retried a moment ago must not be deleted.
        return self._jobs().delete_many({"_id": {"$in": ended}, "state": {"$in": list(states)}}).deleted_count


@dataclass(frozen=True)
class JobStores:
    store: MongoJobStore
    stats: MongoJobStats
    admin: MongoJobAdmin
    activity: MongoQueueActivity


def open_job_stores(collection: Collection) -> JobStores:
    """The role adapters over one collection (one index guard)."""
    jobs = JobsCollection(collection)
    return JobStores(store=MongoJobStore(jobs), stats=MongoJobStats(jobs), admin=MongoJobAdmin(jobs),
                     activity=MongoQueueActivity(jobs))
