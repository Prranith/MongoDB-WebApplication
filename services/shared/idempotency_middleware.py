"""Idempotency for every mutating API request.

A client sends ``Idempotency-Key`` (or ``X-Idempotency-Key``) on a POST, PUT,
PATCH or DELETE. The first request with a key runs normally and its response
is stored in MongoDB (``idempotency_keys``, 24 h). A repeat of the same key:

* after the first finished: gets the stored response again, with
  ``Idempotent-Replayed: true``; the action does not happen twice;
* while the first is still running: gets 409 ``IDEMPOTENCY_IN_PROGRESS``
  (the browser waits and retries with the same key);
* with a different request body: gets 422 ``IDEMPOTENCY_KEY_REUSED``.

Keys are scoped to the signed-in account (or IP), method and path, so one
user can never receive another user's stored response. 5xx responses are not
stored, so a failed request can be retried. Streaming responses and the
execution routes (which the job queue already de-duplicates by the same key)
pass through. If MongoDB is unreachable, requests run without the check.
"""

from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timedelta, timezone

from flask import g, jsonify, make_response, request, session

from utils.logger import get_logger

log = get_logger(__name__)

COLLECTION = "idempotency_keys"
KEEP_HOURS = 24
PENDING_SECONDS = 120              # a crashed request frees its key after this
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}
MAX_STORED_BYTES = 512 * 1024

# The queue already turns the same key into the same job for these, and
# their responses may be NDJSON streams.
PASS_THROUGH = (
    "/api/sandbox/run", "/api/query", "/api/sql/run", "/api/exam/timer", "/api/exam/grading/drain",
    "/api/analytics/heartbeat", "/api/meeting/event",
)
# Exam submit has its own replay, scoped to the student, that never stores the
# optional hidden-case detail; storing the raw response here would keep it.
PASS_THROUGH_SUFFIXES = ("/run", "/custom-verify", "/generate_test_cases", "/media/chunk", "/submit")

_indexed = False
_lock = threading.Lock()


def _coll():
    global _indexed
    from services.shared.redis_client import get_exam_db
    db = get_exam_db()
    if db is None:
        return None
    coll = db[COLLECTION]
    if not _indexed:
        with _lock:
            if not _indexed:
                try:
                    coll.create_index("expireAt", expireAfterSeconds=0, name="ttl_expire")
                except Exception as exc:
                    log.warning("idempotency_index_failed", error=str(exc)[:200])
                _indexed = True
    return coll


def _owner() -> str:
    user = g.get("user") or {}
    if user.get("id"):
        return f"user:{user['id']}"
    return "ip:" + (request.headers.get("X-Forwarded-For") or request.remote_addr or "").split(",")[0].strip()


def _applies() -> bool:
    if request.method not in MUTATING or not request.path.startswith("/api/"):
        return False
    if request.path.startswith(("/api/admin/", "/api/auth/")):
        # Admin has its own session + CSRF guard; sign-in responses set a
        # session cookie that a replay could not restore. Auth routes keep
        # their own per-route replay.
        return False
    if request.path in PASS_THROUGH or request.path.endswith(PASS_THROUGH_SUFFIXES):
        return False
    return True


def request_key() -> str:
    return str(request.headers.get("Idempotency-Key") or request.headers.get("X-Idempotency-Key") or "").strip()[:200]


def _body_hash() -> str:
    data = request.get_data(cache=True) or b""
    if len(data) > 4 * 1024 * 1024:                 # large uploads: hash the size only
        return f"size:{len(data)}"
    return hashlib.sha256(data).hexdigest()


def before():
    """Returns a response to send instead of running the view, or None."""
    if not _applies():
        return None
    key = request_key()
    if not key:
        return None
    try:
        coll = _coll()
        if coll is None:
            return None
        storage_id = hashlib.sha256(f"{_owner()}|{request.method}|{request.path}|{key}".encode()).hexdigest()
        body_hash = _body_hash()
        now = datetime.now(timezone.utc)
        try:
            coll.insert_one({"_id": storage_id, "state": "pending", "bodyHash": body_hash, "path": request.path,
                             "method": request.method, "owner": _owner(), "createdAt": now,
                             "expireAt": now + timedelta(seconds=PENDING_SECONDS)})
            g.idempotency_id = storage_id
            return None
        except Exception as exc:
            if "duplicate" not in str(exc).lower() and "E11000" not in str(exc):
                raise
        doc = coll.find_one({"_id": storage_id}) or {}
        if doc.get("bodyHash") != body_hash:
            return jsonify({"status": "error", "code": "IDEMPOTENCY_KEY_REUSED",
                            "error": "This request key was already used for a different request."}), 422
        if doc.get("state") == "done":
            response = make_response(doc.get("body") or "", int(doc.get("status") or 200))
            response.headers["Content-Type"] = doc.get("contentType") or "application/json"
            response.headers["Idempotent-Replayed"] = "true"
            return response
        response = jsonify({"status": "error", "code": "IDEMPOTENCY_IN_PROGRESS",
                            "error": "The same request is still being processed. Please wait a moment."})
        response.headers["Retry-After"] = "1"
        return response, 409
    except Exception as exc:
        log.warning("idempotency_check_failed", path=request.path, error=str(exc)[:200])
        return None


def after(response):
    storage_id = g.pop("idempotency_id", None)
    if not storage_id:
        return response
    try:
        coll = _coll()
        if coll is None:
            return response
        if (response.status_code >= 500 or response.is_streamed or response.direct_passthrough
                or getattr(session, "modified", False)):
            coll.delete_one({"_id": storage_id})          # let the client retry
            return response
        body = response.get_data(as_text=True)
        if len(body.encode("utf-8")) > MAX_STORED_BYTES:
            body = json.dumps({"status": "ok", "note": "Request already completed; response too large to replay."})
        coll.update_one({"_id": storage_id}, {"$set": {
            "state": "done", "status": response.status_code, "body": body,
            "contentType": response.headers.get("Content-Type", "application/json"),
            "expireAt": datetime.now(timezone.utc) + timedelta(hours=KEEP_HOURS)}})
    except Exception as exc:
        log.warning("idempotency_store_failed", error=str(exc)[:200])
    return response
