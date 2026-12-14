"""MongoDB-backed queue for graded coding submissions.

Vercel functions cannot run a worker in the background, so the queue is
drained by requests that are already open:

* ``POST .../submit`` stores the job and, when fewer than ``SLOTS`` jobs are
  grading, grades it straight away (under light load Submit behaves exactly
  as before).  Otherwise it answers ``queued`` at once.
* ``GET .../grading/<job>`` (the student's status check, with backoff) grades
  the oldest waiting job while a slot is free, then reports the status.

Guarantees, all through atomic MongoDB updates:

* a job is claimed by one worker at a time, under a lease; a worker that dies
  mid-grade loses the lease and the job is picked up again;
* a job is tried at most ``MAX_ATTEMPTS`` times, then marked failed;
* one student's jobs are graded one at a time (their answers are stored in a
  single record, so two at once could overwrite each other);
* a retried Submit (same per-click key) is one job; a newer submission of the
  same question replaces an older one that is still waiting;
* at most ``SLOTS`` jobs grade at once across all instances (a soft cap: two
  workers starting at the same instant can briefly exceed it by one or two).
"""

from __future__ import annotations

import hashlib
import os
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone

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


JOBS_COLLECTION = os.getenv("EXAM_GRADING_COLLECTION", "grading_jobs")
LOCKS_COLLECTION = os.getenv("EXAM_GRADING_LOCKS_COLLECTION", "grading_locks")
SLOTS = _env_int("EXAM_GRADING_SLOTS", 8, 1, 200)          # jobs grading at once
LEASE_SECONDS = _env_int("EXAM_GRADING_LEASE_SECONDS", 90, 30, 600)
MAX_ATTEMPTS = _env_int("EXAM_GRADING_MAX_ATTEMPTS", 3, 1, 10)
START_WINDOW_SECONDS = _env_int("EXAM_GRADING_START_WINDOW_SECONDS", 10, 1, 40)
KEEP_SECONDS = 3 * 24 * 3600                                # finished jobs expire

QUEUED, RUNNING, DONE, FAILED, SUPERSEDED = "queued", "running", "done", "failed", "superseded"

_indexed = False
_index_lock = threading.Lock()


class GradingQueueUnavailable(RuntimeError):
    """The job store (MongoDB) is not reachable."""


def enabled() -> bool:
    return os.getenv("EXAM_GRADING_QUEUE", "1").strip().lower() not in {"0", "false", "no", "off"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _db():
    db = get_exam_db()
    if db is None:
        raise GradingQueueUnavailable("The grading queue database is unavailable")
    return db


def _jobs():
    global _indexed
    coll = _db()[JOBS_COLLECTION]
    if not _indexed:
        with _index_lock:
            if not _indexed:
                coll.create_index([("status", 1), ("availableAt", 1), ("createdAt", 1)], name="claim_order")
                coll.create_index([("status", 1), ("leaseUntil", 1)], name="active_leases")
                coll.create_index([("roomId", 1), ("studentId", 1), ("questionId", 1), ("status", 1)], name="by_question")
                coll.create_index("key", unique=True, name="submission_key")
                coll.create_index("expireAt", expireAfterSeconds=0, name="expire")
                _indexed = True
    return coll


def _locks():
    return _db()[LOCKS_COLLECTION]


def _job_key(room_id: str, student_id: str, question_id: str, client_key: str = "") -> str:
    """The browser sends one key per Submit click, so a retried request maps to
    the same job. Without a key every request is its own submission."""
    basis = f"client|{room_id}|{student_id}|{question_id}|{client_key}" if client_key else f"anon|{uuid.uuid4().hex}"
    return hashlib.sha256(basis.encode("utf-8")).hexdigest()


# ── Enqueue ──────────────────────────────────────────────────────────────────

def enqueue(room_id: str, student_id: str, question_id: str, marks: int, body: dict, client_key: str = "") -> dict:
    """Store a submission as a job and return it. Idempotent per submission."""
    coll = _jobs()
    key = _job_key(room_id, student_id, question_id, client_key)
    now = _now()
    doc = {
        "_id": f"g_{key[:32]}",
        "key": key,
        "roomId": room_id,
        "studentId": student_id,
        "questionId": question_id,
        "serial": f"{room_id}|{student_id}",
        "marks": int(marks or 0),
        "body": {"code": str(body.get("code") or ""), "language": str(body.get("language") or "python")},
        "status": QUEUED,
        "attempts": 0,
        "availableAt": now,
        "leaseUntil": now,
        "createdAt": now,
        "updatedAt": now,
        "expireAt": now + timedelta(seconds=KEEP_SECONDS),
    }
    try:
        coll.insert_one(doc)
    except DuplicateKeyError:
        existing = coll.find_one({"key": key}) or doc
        if existing.get("status") in (FAILED, SUPERSEDED):
            # Submitting the same answer again retries it.
            existing = coll.find_one_and_update(
                {"_id": existing["_id"], "status": {"$in": [FAILED, SUPERSEDED]}},
                {"$set": {"status": QUEUED, "attempts": 0, "availableAt": now, "leaseUntil": now,
                          "createdAt": now, "updatedAt": now, "expireAt": now + timedelta(seconds=KEEP_SECONDS)},
                 "$unset": {"error": "", "errorKind": "", "result": "", "supersededBy": ""}},
                return_document=ReturnDocument.AFTER,
            ) or coll.find_one({"_id": existing["_id"]}) or existing
        doc = existing
    # A newer submission of the same question makes older waiting ones moot.
    coll.update_many(
        {"roomId": room_id, "studentId": student_id, "questionId": question_id,
         "status": QUEUED, "_id": {"$ne": doc["_id"]}, "createdAt": {"$lte": doc["createdAt"]}},
        {"$set": {"status": SUPERSEDED, "supersededBy": doc["_id"], "updatedAt": now}},
    )
    return doc


# ── Claiming ─────────────────────────────────────────────────────────────────

def grading_now() -> int:
    """Jobs currently being graded (leases still alive)."""
    return _jobs().count_documents({"status": RUNNING, "leaseUntil": {"$gt": _now()}})


def _claimable(now: datetime) -> dict:
    return {"$or": [
        {"status": QUEUED, "availableAt": {"$lte": now}},
        {"status": RUNNING, "leaseUntil": {"$lt": now}},       # its worker died
    ]}


def _claim(token: str, job_id: str | None = None, skip=()) -> dict | None:
    now = _now()
    query = _claimable(now)
    if job_id:
        query = {"$and": [query, {"_id": job_id}]}
    elif skip:
        query = {"$and": [query, {"_id": {"$nin": list(skip)}}]}
    return _jobs().find_one_and_update(
        query,
        {"$set": {"status": RUNNING, "owner": token, "leaseUntil": now + timedelta(seconds=LEASE_SECONDS),
                  "startedAt": now, "updatedAt": now},
         "$inc": {"attempts": 1}},
        sort=[("createdAt", 1)],
        return_document=ReturnDocument.AFTER,
    )


def _lock_student(serial: str, token: str) -> bool:
    now = _now()
    try:
        _locks().find_one_and_update(
            {"_id": serial, "leaseUntil": {"$lt": now}},
            {"$set": {"owner": token, "leaseUntil": now + timedelta(seconds=LEASE_SECONDS)}},
            upsert=True,
        )
        return True
    except DuplicateKeyError:          # another worker holds this student's lock
        return False


def _unlock_student(serial: str, token: str) -> None:
    try:
        _locks().delete_one({"_id": serial, "owner": token})
    except Exception as exc:          # the lease expires on its own
        log.warning("grading_unlock_failed", error=str(exc)[:200])


def _finish(job: dict, token: str, fields: dict) -> None:
    now = _now()
    fields.update({"updatedAt": now, "finishedAt": now, "expireAt": now + timedelta(seconds=KEEP_SECONDS)})
    _jobs().update_one({"_id": job["_id"], "owner": token}, {"$set": fields})


def _release(job: dict, token: str, delay: float, refund_attempt: bool = False) -> None:
    now = _now()
    update = {"$set": {"status": QUEUED, "availableAt": now + timedelta(seconds=delay), "leaseUntil": now, "updatedAt": now}}
    if refund_attempt:
        update["$inc"] = {"attempts": -1}
    _jobs().update_one({"_id": job["_id"], "owner": token, "status": RUNNING}, update)


# ── Grading one job ──────────────────────────────────────────────────────────

def client_payload(res: dict) -> dict:
    """The response a student sees for a graded coding submission."""
    out = {"status": "ok", "score": res["score"], "maxMarks": res["maxMarks"], "correct": res.get("correct", False)}
    for key in ("passedCount", "totalCount", "cases", "verdict", "error", "runtimeMs"):
        if key in res:
            out[key] = res[key]
    return out


def _grade(job: dict) -> dict:
    from services.submission.submission_service import SubmissionService

    res = SubmissionService.submit_answer(
        job["roomId"], job["studentId"], job["questionId"], "coding", job.get("marks", 0),
        dict(job.get("body") or {}), queued=True,
    )
    return client_payload(res)


def _process(job: dict, token: str) -> str:
    if int(job.get("attempts") or 0) > MAX_ATTEMPTS:
        _finish(job, token, {"status": FAILED, "error": "Grading failed repeatedly. Submit again.", "errorKind": "retries"})
        return FAILED
    if not _lock_student(job["serial"], token):
        _release(job, token, delay=1.0, refund_attempt=True)
        return "busy"
    try:
        try:
            result = _grade(job)
        except PermissionError as exc:      # removed from the exam: never retried
            message = str(exc)
            kicked = message.startswith("kicked:")
            _finish(job, token, {"status": FAILED, "errorKind": "kicked" if kicked else "forbidden",
                                 "error": message[7:] if kicked else message})
            return FAILED
        except (KeyError, ValueError) as exc:   # question or room gone: never retried
            _finish(job, token, {"status": FAILED, "errorKind": "invalid", "error": str(exc).strip("'\"")})
            return FAILED
        except Exception as exc:
            log.error("grading_job_failed", job_id=job["_id"], attempt=job.get("attempts"), error=str(exc)[:300])
            if int(job.get("attempts") or 0) >= MAX_ATTEMPTS:
                _finish(job, token, {"status": FAILED, "errorKind": "error",
                                     "error": "The grader could not finish this submission. Submit again."})
                return FAILED
            _release(job, token, delay=5.0 * int(job.get("attempts") or 1))
            return "retry"
        _finish(job, token, {"status": DONE, "result": result})
        return DONE
    finally:
        _unlock_student(job["serial"], token)


# ── Draining ─────────────────────────────────────────────────────────────────

def grade_own(job_id: str) -> bool:
    """Submit's fast path: grade this job now if a slot is free. True when graded."""
    if grading_now() >= SLOTS:
        return False
    token = uuid.uuid4().hex
    job = _claim(token, job_id=job_id)
    if job is None:
        return False
    return _process(job, token) in (DONE, FAILED)


def drain(prefer_job_id: str | None = None, window: float | None = None) -> int:
    """Grade waiting jobs while slots are free; a job is only started within
    ``window`` seconds, so the request finishes inside Vercel's time limit.
    ``prefer_job_id`` is tried first and ends the loop once it is graded."""
    window = START_WINDOW_SECONDS if window is None else window
    started = time.monotonic()
    token = uuid.uuid4().hex
    graded, skip = 0, set()
    while time.monotonic() - started < window:
        if grading_now() >= SLOTS:
            break
        job = _claim(token, job_id=prefer_job_id) if prefer_job_id else None
        own = job is not None
        if job is None:
            job = _claim(token, skip=skip)
        if job is None:
            break
        outcome = _process(job, token)
        if outcome == "busy":
            skip.add(job["_id"])
            continue
        graded += 1
        if own and outcome in (DONE, FAILED):
            break
    return graded


# ── Status ───────────────────────────────────────────────────────────────────

def get_job(job_id: str) -> dict | None:
    return _jobs().find_one({"_id": job_id})


def position(job: dict) -> int:
    """How many jobs will be graded before this one (0 = next)."""
    return _jobs().count_documents({"status": QUEUED, "createdAt": {"$lt": job["createdAt"]}})


def status_payload(job: dict) -> dict:
    """What the student's status check returns. Never includes the code."""
    state = job.get("status")
    if state == DONE:
        return {**(job.get("result") or {"status": "ok"}), "jobId": job["_id"], "grading": DONE}
    if state == FAILED:
        out = {"status": "error", "grading": FAILED, "jobId": job["_id"], "error": job.get("error") or "Grading failed"}
        if job.get("errorKind") == "kicked":
            out.update({"error": "kicked", "message": job.get("error") or "Removed by Mentor"})
        return out
    if state == SUPERSEDED:
        return {"status": "superseded", "grading": SUPERSEDED, "jobId": job["_id"], "supersededBy": job.get("supersededBy")}
    alive = state == RUNNING and job.get("leaseUntil") and _aware(job["leaseUntil"]) > _now()
    payload = {"status": "queued", "grading": RUNNING if alive else QUEUED, "jobId": job["_id"]}
    if not alive:
        payload["position"] = position(job)
    return payload


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
