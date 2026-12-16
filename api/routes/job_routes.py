"""Shared plumbing between the HTTP routes and the MongoDB execution queue.

Every program run, query and graded submission becomes a job. The request
that creates it runs it straight away when a slot is free; otherwise it
answers ``{"status": "queued", "jobId": ...}`` and the browser follows the
job through ``GET /api/jobs/<id>`` (which also lends a hand draining).
"""

from __future__ import annotations

import json

from bson import json_util
from flask import Blueprint, g, jsonify, request

from services.execution import job_handlers  # noqa: F401  (registers handlers)
from services.execution import mongo_queue

jobs_bp = Blueprint("jobs_bp", __name__)


def owner_id() -> str:
    user = getattr(g, "user", None) or {}
    if user.get("id"):
        return f"user:{user['id']}"
    return f"anon:{request.headers.get('X-Forwarded-For', request.remote_addr or '').split(',')[0].strip()}"


def client_key() -> str:
    body = request.get_json(silent=True) or {}
    return str(request.headers.get("Idempotency-Key") or body.get("submissionKey") or body.get("runKey") or "")[:128]


def rate_limited(rule: str, subject: str | None = None):
    """Take a token for ``rule``; returns a 429 response when none is left, else None."""
    from services.shared import token_bucket

    info = token_bucket.consume(rule, subject or owner_id())
    if info["allowed"]:
        return None
    response = jsonify({
        "status": "error", "code": "RATE_LIMITED", "error": token_bucket.message(info),
        "stderr": token_bucket.message(info), "retryAfter": info["retryAfter"],
        "limit": {"burst": info["burst"], "refillSeconds": info["every"], "rule": rule},
    })
    response.headers["Retry-After"] = str(info["retryAfter"])
    response.headers["X-RateLimit-Limit"] = str(info["burst"])
    response.headers["X-RateLimit-Remaining"] = "0"
    return response, 429


def safe(body):
    return json.loads(json_util.dumps(body))


def run_job(kind: str, payload: dict, *, serial: str = "", priority: int = mongo_queue.PRIORITY_RUN,
            supersede_scope: str = "", meta: dict | None = None, key: str | None = None):
    """Run ``kind`` through the queue and return a Flask (response, status)."""
    owner = owner_id()
    body, http = mongo_queue.run(
        kind, payload, owner=owner, serial=serial or owner, client_key=client_key() if key is None else key,
        priority=priority, supersede_scope=supersede_scope, meta=meta or {})
    if http == 200 and body.get("status") == "error" and str(body.get("code", "")).startswith("EXECUTION_"):
        http = 503
    return jsonify(safe(body)), http


@jobs_bp.route("/api/jobs/<job_id>", methods=["GET"])
def job_status(job_id):
    try:
        job = mongo_queue.get_job(job_id)
        student = request.args.get("studentId")
        if not job or job.get("owner") != owner_id() or (
                student is not None and (job.get("meta") or {}).get("studentId") not in (None, student)):
            return jsonify({"status": "error", "error": "Job not found"}), 404
        if job.get("status") in (mongo_queue.QUEUED, mongo_queue.RUNNING):
            mongo_queue.drain(prefer_job_id=job_id)
            job = mongo_queue.get_job(job_id) or job
        body, http = mongo_queue.status_payload(job)
        return jsonify(safe(body)), http
    except mongo_queue.QueueUnavailable:
        return jsonify({"status": "error", "error": "Queue unavailable, please retry"}), 503
