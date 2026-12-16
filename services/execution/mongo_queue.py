"""MongoDB execution queue for every code and query run.

Vercel functions cannot keep a worker running, so jobs are executed by
requests that are already open:

* the request that creates a job runs it straight away when fewer than
  ``SLOTS`` jobs are running (under light load nothing changes for users);
  otherwise it answers ``{"status": "queued", "jobId": ...}`` at once;
* ``GET /api/jobs/<id>`` (the browser follows a queued job with backoff) runs
  the next waiting job while a slot is free, then reports the job's state.

Guarantees, all through atomic MongoDB updates:

* a job is claimed by one worker at a time, under a lease; when a worker dies
  mid-run its lease expires and the job is picked up again;
* at most ``MAX_ATTEMPTS`` tries, then the job is marked failed;
* jobs that share a ``serial`` key run one at a time (one student's graded
  answers live in one record; one user's runs cannot take every slot);
* a retried request (same client key) is the same job; a newer graded
  submission replaces an older one that is still waiting;
* interactive runs (priority 0) are taken before graded submissions
  (priority 1), oldest first within a priority;
* at most ``SLOTS`` jobs run at once across all instances (a soft cap).
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Callable

from bson import json_util
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from services.shared.redis_client import get_exam_db
from utils.logger import get_logger

log = get_logger(__name__)


def _env_int(name: str, default: int, low: int, high: int) -> int:
    try:
        return max(low, min(high, int(os.getenv(name, str(default)))))
    except ValueError:
        return default


JOBS_COLLECTION = os.getenv("EXECUTION_QUEUE_COLLECTION", "grading_jobs")
LOCKS_COLLECTION = os.getenv("EXECUTION_QUEUE_LOCKS_COLLECTION", "grading_locks")
SLOTS = _env_int("EXECUTION_QUEUE_SLOTS", _env_int("EXAM_GRADING_SLOTS", 8, 1, 200), 1, 200)
LEASE_SECONDS = _env_int("EXECUTION_QUEUE_LEASE_SECONDS", 90, 30, 600)
MAX_ATTEMPTS = _env_int("EXECUTION_QUEUE_MAX_ATTEMPTS", 3, 1, 10)
START_WINDOW_SECONDS = _env_int("EXECUTION_QUEUE_START_WINDOW_SECONDS", 10, 1, 40)
KEEP_SECONDS = 3 * 24 * 3600
RESULT_LIMIT = 4 * 1024 * 1024          # stored result size; larger ones are returned inline only

QUEUED, RUNNING, DONE, FAILED, SUPERSEDED = "queued", "running", "done", "failed", "superseded"
PRIORITY_RUN, PRIORITY_SUBMIT = 0, 1

HANDLERS: dict[str, Callable[[dict], dict]] = {}

_indexed = False
_index_lock = threading.Lock()


class QueueUnavailable(RuntimeError):
    """The job store (MongoDB) is not reachable."""


class JobRejected(Exception):
    """A job that can never succeed (bad input, removed student): not retried.

    ``kind`` is one of invalid, forbidden, kicked; ``http_status`` the status a
    synchronous caller should answer with.
    """

    def __init__(self, message: str, kind: str = "invalid", http_status: int = 400):
        super().__init__(message)
        self.kind = kind
        self.http_status = http_status


def handler(kind: str):
    def wrap(fn):
        HANDLERS[kind] = fn
        return fn
    return wrap


# ── Live settings ────────────────────────────────────────────────────────────
# Administrators change these from the admin portal; they are stored in MongoDB
# and every instance re-reads them every few seconds, so no redeploy is needed.
# The environment variables above are the defaults when nothing is stored.

SETTINGS_COLLECTION = "queue_settings"
SETTINGS_ID = "execution"
SETTINGS_TTL_SECONDS = 10
SETTING_LIMITS = {"slots": (1, 200), "leaseSeconds": (30, 600), "maxAttempts": (1, 10)}
_settings_cache: dict = {"at": 0.0, "doc": {}}


def _stored_settings() -> dict:
    now = time.monotonic()
    if now - _settings_cache["at"] < SETTINGS_TTL_SECONDS:
        return _settings_cache["doc"]
    doc = {}
    try:
        db = _db()
        doc = db[SETTINGS_COLLECTION].find_one({"_id": SETTINGS_ID}) or {}
    except Exception as exc:                  # keep the last known values
        log.warning("queue_settings_read_failed", error=str(exc)[:200])
        doc = _settings_cache["doc"]
    _settings_cache.update(at=now, doc=doc)
    return doc


def settings() -> dict:
    """Effective settings: stored values over the environment defaults."""
    stored = _stored_settings()
    flag = os.getenv("EXECUTION_QUEUE", os.getenv("EXAM_GRADING_QUEUE", "1"))
    out = {
        "slots": SLOTS, "leaseSeconds": LEASE_SECONDS, "maxAttempts": MAX_ATTEMPTS,
        "enabled": flag.strip().lower() not in {"0", "false", "no", "off"},
    }
    for key, (low, high) in SETTING_LIMITS.items():
        if isinstance(stored.get(key), (int, float)) and not isinstance(stored.get(key), bool):
            out[key] = max(low, min(high, int(stored[key])))
    if isinstance(stored.get("enabled"), bool):
        out["enabled"] = stored["enabled"]
    out["source"] = {k: ("admin" if k in stored else "default") for k in ("slots", "leaseSeconds", "maxAttempts", "enabled")}
    out["updatedAt"], out["updatedBy"] = stored.get("updatedAt"), stored.get("updatedBy")
    return out


def update_settings(changes: dict, by: str = "") -> dict:
    """Store new values (validated); ``None`` resets a value to its default."""
    sets, unsets = {}, {}
    for key, value in (changes or {}).items():
        if key in SETTING_LIMITS:
            if value is None:
                unsets[key] = ""
                continue
            low, high = SETTING_LIMITS[key]
            try:
                number = int(value)
            except (TypeError, ValueError):
                raise ValueError(f"{key} must be a whole number")
            if not low <= number <= high:
                raise ValueError(f"{key} must be between {low} and {high}")
            sets[key] = number
        elif key == "enabled":
            if value is None:
                unsets[key] = ""
            elif isinstance(value, bool):
                sets[key] = value
            else:
                raise ValueError("enabled must be true or false")
    update = {"$set": {**sets, "updatedAt": _now(), "updatedBy": by}}
    if unsets:
        update["$unset"] = unsets
    _db()[SETTINGS_COLLECTION].update_one({"_id": SETTINGS_ID}, update, upsert=True)
    _settings_cache["at"] = 0.0                # this instance applies it at once
    return settings()


def slots() -> int:
    return settings()["slots"]


def enabled() -> bool:
    return settings()["enabled"]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value):
    if isinstance(value, datetime) and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _db():
    db = get_exam_db()
    if db is None:
        raise QueueUnavailable("The execution queue database is unavailable")
    return db


def jobs():
    global _indexed
    coll = _db()[JOBS_COLLECTION]
    if not _indexed:
        with _index_lock:
            if not _indexed:
                coll.create_index([("status", 1), ("availableAt", 1), ("priority", 1), ("createdAt", 1)], name="claim_order_v2")
                coll.create_index([("status", 1), ("leaseUntil", 1)], name="active_leases")
                coll.create_index([("supersedeScope", 1), ("status", 1)], name="supersede")
                coll.create_index([("finishedAt", -1)], name="recent")
                coll.create_index([("createdAt", -1)], name="newest")
                coll.create_index([("status", 1), ("createdAt", -1)], name="status_newest")
                coll.create_index([("owner", 1), ("createdAt", -1)], name="owner_newest")
                coll.create_index([("meta.roomId", 1), ("createdAt", -1)], name="room_newest")
                coll.create_index("key", unique=True, name="submission_key")
                coll.create_index("expireAt", expireAfterSeconds=0, name="expire")
                _indexed = True
    return coll


def locks():
    return _db()[LOCKS_COLLECTION]


# ── Enqueue ──────────────────────────────────────────────────────────────────

def _key(kind: str, owner: str, client_key: str) -> str:
    """A client key makes a retried request the same job; without one every
    request is its own job."""
    basis = f"client|{kind}|{owner}|{client_key}" if client_key else f"anon|{uuid.uuid4().hex}"
    return hashlib.sha256(basis.encode("utf-8")).hexdigest()


def enqueue(kind: str, payload: dict, *, owner: str = "", serial: str = "", client_key: str = "",
            priority: int = PRIORITY_RUN, supersede_scope: str = "", meta: dict | None = None) -> dict:
    if kind not in HANDLERS:
        raise ValueError(f"Unknown job kind: {kind}")
    coll = jobs()
    key = _key(kind, owner, client_key)
    now = _now()
    doc = {
        "_id": f"j_{key[:32]}",
        "key": key,
        "kind": kind,
        "payload": payload,
        "owner": owner,
        "serial": serial,
        "priority": priority,
        "meta": meta or {},
        "status": QUEUED,
        "attempts": 0,
        "availableAt": now,
        "leaseUntil": now,
        "createdAt": now,
        "updatedAt": now,
        "expireAt": now + timedelta(seconds=KEEP_SECONDS),
    }
    if supersede_scope:
        doc["supersedeScope"] = supersede_scope
    try:
        coll.insert_one(doc)
    except DuplicateKeyError:
        existing = coll.find_one({"key": key}) or doc
        if existing.get("status") in (FAILED, SUPERSEDED):      # the same request again retries it
            existing = coll.find_one_and_update(
                {"_id": existing["_id"], "status": {"$in": [FAILED, SUPERSEDED]}},
                {"$set": {"status": QUEUED, "attempts": 0, "availableAt": now, "leaseUntil": now,
                          "createdAt": now, "updatedAt": now, "expireAt": now + timedelta(seconds=KEEP_SECONDS)},
                 "$unset": {"error": "", "errorKind": "", "resultJson": "", "supersededBy": ""}},
                return_document=ReturnDocument.AFTER,
            ) or coll.find_one({"_id": existing["_id"]}) or existing
        doc = existing
    if supersede_scope:
        coll.update_many(
            {"supersedeScope": supersede_scope, "status": QUEUED, "_id": {"$ne": doc["_id"]},
             "createdAt": {"$lte": doc["createdAt"]}},
            {"$set": {"status": SUPERSEDED, "supersededBy": doc["_id"], "updatedAt": now}},
        )
    return doc


# ── Claiming and running ─────────────────────────────────────────────────────

def running_now() -> int:
    return jobs().count_documents({"status": RUNNING, "leaseUntil": {"$gt": _now()}})


def _claim(token: str, job_id: str | None = None, skip=()) -> dict | None:
    now = _now()
    query = {"$or": [
        {"status": QUEUED, "availableAt": {"$lte": now}},
        {"status": RUNNING, "leaseUntil": {"$lt": now}},       # its worker died
    ]}
    if job_id:
        query = {"$and": [query, {"_id": job_id}]}
    elif skip:
        query = {"$and": [query, {"_id": {"$nin": list(skip)}}]}
    return jobs().find_one_and_update(
        query,
        {"$set": {"status": RUNNING, "worker": token, "leaseUntil": now + timedelta(seconds=settings()["leaseSeconds"]),
                  "startedAt": now, "updatedAt": now},
         "$inc": {"attempts": 1}},
        sort=[("priority", 1), ("createdAt", 1)],
        return_document=ReturnDocument.AFTER,
    )


def _lock(serial: str, token: str) -> bool:
    if not serial:
        return True
    now = _now()
    try:
        locks().find_one_and_update(
            {"_id": serial, "leaseUntil": {"$lt": now}},
            {"$set": {"owner": token, "leaseUntil": now + timedelta(seconds=settings()["leaseSeconds"])}},
            upsert=True,
        )
        return True
    except DuplicateKeyError:          # another worker holds it
        return False


def _unlock(serial: str, token: str) -> None:
    if not serial:
        return
    try:
        locks().delete_one({"_id": serial, "owner": token})
    except Exception as exc:          # the lease expires on its own
        log.warning("queue_unlock_failed", error=str(exc)[:200])


def _finish(job: dict, token: str, fields: dict) -> None:
    now = _now()
    started = _aware(job.get("startedAt")) or now
    created = _aware(job.get("createdAt")) or started
    fields.update({
        "updatedAt": now, "finishedAt": now, "expireAt": now + timedelta(seconds=KEEP_SECONDS),
        "runMs": int((now - started).total_seconds() * 1000),
        "waitMs": max(0, int((started - created).total_seconds() * 1000)),
    })
    jobs().update_one({"_id": job["_id"], "worker": token}, {"$set": fields})


def _release(job: dict, token: str, delay: float, refund_attempt: bool = False) -> None:
    now = _now()
    update = {"$set": {"status": QUEUED, "availableAt": now + timedelta(seconds=delay), "leaseUntil": now, "updatedAt": now}}
    if refund_attempt:
        update["$inc"] = {"attempts": -1}
    jobs().update_one({"_id": job["_id"], "worker": token, "status": RUNNING}, update)


def _encode(result: dict) -> str:
    text = json_util.dumps(result, default=str)
    if len(text) > RESULT_LIMIT:
        text = json.dumps({"status": "error", "error": "The result was too large to keep. Run again with a smaller limit."})
    return text


def _process(job: dict, token: str) -> tuple[str, dict | None]:
    """Run one claimed job. Returns (outcome, result-or-None)."""
    if int(job.get("attempts") or 0) > settings()["maxAttempts"]:
        _finish(job, token, {"status": FAILED, "error": "The job failed repeatedly. Try again.", "errorKind": "retries"})
        return FAILED, None
    serial = job.get("serial") or ""
    if not _lock(serial, token):
        _release(job, token, delay=1.0, refund_attempt=True)
        return "busy", None
    try:
        fn = HANDLERS.get(job.get("kind") or "")
        if fn is None:
            _finish(job, token, {"status": FAILED, "error": f"Unknown job kind {job.get('kind')}", "errorKind": "invalid"})
            return FAILED, None
        try:
            result = fn(dict(job.get("payload") or {}))
        except JobRejected as exc:
            _finish(job, token, {"status": FAILED, "error": str(exc), "errorKind": exc.kind, "httpStatus": exc.http_status})
            return FAILED, None
        except Exception as exc:
            log.error("queue_job_failed", job_id=job["_id"], kind=job.get("kind"), attempt=job.get("attempts"), error=str(exc)[:300])
            if int(job.get("attempts") or 0) >= settings()["maxAttempts"]:
                _finish(job, token, {"status": FAILED, "errorKind": "error", "httpStatus": 500,
                                     "error": "The server could not finish this job. Try again.", "lastError": str(exc)[:500]})
                return FAILED, None
            _release(job, token, delay=5.0 * int(job.get("attempts") or 1))
            return "retry", None
        _finish(job, token, {"status": DONE, "resultJson": _encode(result)})
        return DONE, result
    finally:
        _unlock(serial, token)


def run_own(job_id: str) -> tuple[str, dict | None]:
    """Run this job now if a slot is free. Returns (outcome, result)."""
    if running_now() >= slots():
        return "full", None
    token = uuid.uuid4().hex
    job = _claim(token, job_id=job_id)
    if job is None:
        return "taken", None
    return _process(job, token)


def drain(prefer_job_id: str | None = None, window: float | None = None) -> int:
    """Run waiting jobs while slots are free. A job is only started within
    ``window`` seconds so the request ends inside Vercel's time limit.
    ``prefer_job_id`` is tried first and ends the loop once it has run."""
    window = START_WINDOW_SECONDS if window is None else window
    started = time.monotonic()
    token = uuid.uuid4().hex
    ran, skip = 0, set()
    while time.monotonic() - started < window:
        if running_now() >= slots():
            break
        job = _claim(token, job_id=prefer_job_id) if prefer_job_id else None
        own = job is not None
        if job is None:
            job = _claim(token, skip=skip)
        if job is None:
            break
        outcome, _ = _process(job, token)
        if outcome == "busy":
            skip.add(job["_id"])
            continue
        ran += 1
        if own and outcome in (DONE, FAILED):
            break
    return ran


# ── Results ──────────────────────────────────────────────────────────────────

def get_job(job_id: str) -> dict | None:
    return jobs().find_one({"_id": job_id})


def position(job: dict) -> int:
    """Waiting jobs that run before this one (0 = next)."""
    created = job.get("createdAt")
    priority = int(job.get("priority") or 0)
    return jobs().count_documents({"status": QUEUED, "$or": [
        {"priority": {"$lt": priority}},
        {"priority": priority, "createdAt": {"$lt": created}},
    ]})


def status_payload(job: dict, result: dict | None = None) -> tuple[dict, int]:
    """(body, http status) for a job. Never includes the job's input."""
    state = job.get("status")
    if state == DONE:
        if result is None:
            try:
                result = json_util.loads(job.get("resultJson") or "{}")
            except ValueError:
                result = {"status": "error", "error": "The stored result could not be read"}
        body = dict(result)
        http = int(body.pop("_httpStatus", 200) or 200)
        body.update({"jobId": job["_id"], "job": DONE})
        return body, http
    if state == FAILED:
        body = {"status": "error", "job": FAILED, "jobId": job["_id"], "error": job.get("error") or "The job failed"}
        if job.get("errorKind") == "kicked":
            body.update({"error": "kicked", "message": job.get("error") or "Removed by Mentor"})
        return body, int(job.get("httpStatus") or (400 if job.get("errorKind") == "invalid" else 500))
    if state == SUPERSEDED:
        return {"status": "superseded", "job": SUPERSEDED, "jobId": job["_id"], "supersededBy": job.get("supersededBy")}, 200
    alive = state == RUNNING and _aware(job.get("leaseUntil")) and _aware(job["leaseUntil"]) > _now()
    body = {"status": "queued", "job": RUNNING if alive else QUEUED, "jobId": job["_id"]}
    if not alive:
        body["position"] = position(job)
    return body, 200


def run(kind: str, payload: dict, **options) -> tuple[dict, int]:
    """Create a job and run it now if a slot is free: (body, http status).

    The body is the job's result when it ran, or ``{"status": "queued"}``.
    When MongoDB is unreachable the job runs inline, as before the queue.
    """
    if not enabled():
        return _inline(kind, payload)
    try:
        job = enqueue(kind, payload, **options)
        outcome, result = "skip", None
        if job.get("status") in (QUEUED, RUNNING):
            outcome, result = run_own(job["_id"])
        if outcome == DONE:
            job = {**job, "status": DONE}
        else:
            job = get_job(job["_id"]) or job
        return status_payload(job, result if outcome == DONE else None)
    except QueueUnavailable:
        log.warning("queue_unavailable_inline", kind=kind)
        return _inline(kind, payload)


def _inline(kind: str, payload: dict) -> tuple[dict, int]:
    try:
        body = dict(HANDLERS[kind](payload))
    except JobRejected as exc:
        body = {"status": "error", "error": str(exc)}
        if exc.kind == "kicked":
            body.update({"error": "kicked", "message": str(exc)})
        return body, exc.http_status
    http = int(body.pop("_httpStatus", 200) or 200)
    return body, http


# ── Numbers for the admin portal ─────────────────────────────────────────────

def stats(window_minutes: int = 15) -> dict:
    coll = jobs()
    now = _now()
    since = now - timedelta(minutes=window_minutes)
    by_status = {row["_id"]: row["n"] for row in coll.aggregate([{"$group": {"_id": "$status", "n": {"$sum": 1}}}])}
    by_kind = {}
    for row in coll.aggregate([
        {"$match": {"status": {"$in": [QUEUED, RUNNING]}}},
        {"$group": {"_id": {"kind": "$kind", "status": "$status"}, "n": {"$sum": 1}}},
    ]):
        kind = (row["_id"] or {}).get("kind") or "exam_submit"
        by_kind.setdefault(kind, {})[(row["_id"] or {}).get("status")] = row["n"]
    recent = list(coll.aggregate([
        {"$match": {"finishedAt": {"$gte": since}}},
        {"$group": {"_id": {"kind": "$kind", "status": "$status"}, "n": {"$sum": 1},
                    "avgRun": {"$avg": "$runMs"}, "maxRun": {"$max": "$runMs"},
                    "avgWait": {"$avg": "$waitMs"}, "maxWait": {"$max": "$waitMs"}}},
    ]))
    oldest = coll.find_one({"status": QUEUED}, sort=[("createdAt", 1)], projection={"createdAt": 1})
    oldest_age = int((now - _aware(oldest["createdAt"])).total_seconds()) if oldest else 0
    finished = sum(r["n"] for r in recent)
    return {
        "slots": slots(),
        "runningNow": running_now(),
        "queued": by_status.get(QUEUED, 0),
        "byStatus": by_status,
        "activeByKind": by_kind,
        "oldestWaitingSeconds": oldest_age,
        "windowMinutes": window_minutes,
        "finishedInWindow": finished,
        "throughputPerMinute": round(finished / max(1, window_minutes), 2),
        "recent": [{
            "kind": (r["_id"] or {}).get("kind") or "exam_submit", "status": (r["_id"] or {}).get("status"), "count": r["n"],
            "avgRunMs": int(r.get("avgRun") or 0), "maxRunMs": int(r.get("maxRun") or 0),
            "avgWaitMs": int(r.get("avgWait") or 0), "maxWaitMs": int(r.get("maxWait") or 0),
        } for r in recent],
        "settings": {**settings(), "startWindowSeconds": START_WINDOW_SECONDS},
    }


def recent_jobs(limit: int = 100, status: str | None = None, *, owner: str = "", room_id: str = "",
                before=None) -> list[dict]:
    """Newest jobs first, filtered by indexed fields; ``before`` (createdAt) pages back."""
    query: dict = {}
    if status:
        query["status"] = status
    if owner:
        query["owner"] = owner
    if room_id:
        query["meta.roomId"] = room_id
    if before is not None:
        query["createdAt"] = {"$lt": before}
    rows = jobs().find(query, {"payload": 0, "resultJson": 0}).sort("createdAt", -1).limit(max(1, min(limit, 500)))
    out = []
    for row in rows:
        out.append({
            "id": row["_id"], "kind": row.get("kind") or "exam_submit", "status": row.get("status"),
            "owner": row.get("owner") or "", "meta": row.get("meta") or {}, "attempts": row.get("attempts", 0),
            "priority": row.get("priority", 0), "createdAt": row.get("createdAt"), "startedAt": row.get("startedAt"),
            "finishedAt": row.get("finishedAt"), "runMs": row.get("runMs"), "waitMs": row.get("waitMs"),
            "error": row.get("error") or "", "lastError": row.get("lastError") or "",
        })
    return out
