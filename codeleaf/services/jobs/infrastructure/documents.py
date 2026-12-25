"""Mapping between ``Job`` and its MongoDB document."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from codeleaf.common.clock import as_utc
from codeleaf.contracts.jobs import JobError, JobState
from codeleaf.services.jobs.domain.model import Completion, Job


def to_document(job: Job) -> dict[str, Any]:
    doc: dict[str, Any] = {
        "_id": job.id,
        "key": job.key,
        "kind": job.kind,
        "payload": dict(job.payload),
        "owner": job.owner,
        "priority": job.priority,
        "serialKey": job.serial_key,
        "supersedeScope": job.supersede_scope,
        "meta": dict(job.meta),
        "state": job.state.value,
        "attempts": job.attempts,
        "availableAt": job.available_at,
        "leaseUntil": job.lease_until,
        "createdAt": job.created_at,
        "updatedAt": job.created_at,
        "expireAt": job.expire_at,
    }
    optional = {
        "worker": job.worker, "startedAt": job.started_at, "finishedAt": job.finished_at, "waitMs": job.wait_ms,
        "runMs": job.run_ms, "result": job.result_json, "error": error_document(job.error),
        "lastError": job.last_error, "supersededBy": job.superseded_by,
    }
    doc.update({k: v for k, v in optional.items() if v is not None})
    return doc


def completion_update(completion: Completion) -> dict[str, Any]:
    fields: dict[str, Any] = {
        "state": completion.state.value, "finishedAt": completion.finished_at, "updatedAt": completion.finished_at,
        "waitMs": completion.wait_ms, "runMs": completion.run_ms, "expireAt": completion.expire_at,
    }
    unset: dict[str, str] = {}
    for name, value in (("result", completion.result_json), ("error", error_document(completion.error)),
                        ("lastError", completion.last_error)):
        if value is not None:
            fields[name] = value
        elif name != "lastError":  # keep the last crash text for operators
            unset[name] = ""
    update: dict[str, Any] = {"$set": fields}
    if unset:
        update["$unset"] = unset
    return update


def from_document(doc: dict[str, Any]) -> Job:
    return Job(
        id=doc["_id"],
        key=doc.get("key") or doc["_id"],
        kind=doc.get("kind") or "",
        payload=doc.get("payload") or {},
        owner=doc.get("owner") or "",
        priority=int(doc.get("priority") or 0),
        state=JobState(doc.get("state") or JobState.QUEUED.value),
        created_at=_aware(doc["createdAt"]),
        available_at=_aware(doc.get("availableAt") or doc["createdAt"]),
        lease_until=_aware(doc.get("leaseUntil") or doc["createdAt"]),
        expire_at=_aware(doc.get("expireAt") or doc["createdAt"]),
        attempts=int(doc.get("attempts") or 0),
        serial_key=doc.get("serialKey") or None,
        supersede_scope=doc.get("supersedeScope") or None,
        meta=doc.get("meta") or {},
        worker=doc.get("worker"),
        started_at=_aware(doc.get("startedAt")),
        finished_at=_aware(doc.get("finishedAt")),
        wait_ms=doc.get("waitMs"),
        run_ms=doc.get("runMs"),
        result_json=doc.get("result"),
        error=_error(doc.get("error")),
        last_error=doc.get("lastError"),
        superseded_by=doc.get("supersededBy"),
    )


def error_document(error: JobError | None) -> dict[str, Any] | None:
    if error is None:
        return None
    return {"code": error.code, "message": error.message, "status": error.status}


def _error(value: Any) -> JobError | None:
    if not isinstance(value, dict):
        return None
    return JobError(str(value.get("code") or "JOB_FAILED"), str(value.get("message") or "The job failed"),
                    int(value.get("status") or 500))


def _aware(value: Any) -> Any:
    if isinstance(value, datetime):
        return as_utc(value).astimezone(UTC)
    return value
