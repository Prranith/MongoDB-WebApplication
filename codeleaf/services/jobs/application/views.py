"""Mapping jobs onto what callers see: the public ``JobView`` and operator dicts."""

from __future__ import annotations

from typing import Any

from codeleaf.common.clock import iso
from codeleaf.contracts.jobs import JobError, JobState, JobView
from codeleaf.services.jobs.domain.model import Job
from codeleaf.services.jobs.domain.policies import ResultCodec


def job_view(job: Job, *, position: int | None = None, estimated_wait_seconds: int | None = None) -> JobView:
    """The caller-facing view. Never includes the payload or operator detail."""
    return JobView(
        id=job.id,
        kind=job.kind,
        state=job.state,
        result=ResultCodec.decode(job.result_json) if job.state is JobState.DONE else None,
        error=job.error if job.state is JobState.FAILED else None,
        position=position if job.state is JobState.QUEUED else None,
        estimated_wait_seconds=estimated_wait_seconds if job.state is JobState.QUEUED else None,
        created_at=job.created_at,
        finished_at=job.finished_at,
    )


def error_dict(error: JobError | None) -> dict[str, Any] | None:
    if error is None:
        return None
    return {"code": error.code, "message": error.message, "status": error.status}


def summary_dict(job: Job) -> dict[str, Any]:
    """One row of the operator job list: no payload, no result."""
    return {
        "id": job.id,
        "kind": job.kind,
        "state": job.state.value,
        "owner": job.owner,
        "priority": job.priority,
        "attempts": job.attempts,
        "serialKey": job.serial_key,
        "supersedeScope": job.supersede_scope,
        "meta": dict(job.meta),
        "createdAt": iso(job.created_at),
        "startedAt": iso(job.started_at),
        "finishedAt": iso(job.finished_at),
        "waitMs": job.wait_ms,
        "runMs": job.run_ms,
        "error": error_dict(job.error),
        "lastError": job.last_error,
        "supersededBy": job.superseded_by,
    }


def detail_dict(job: Job) -> dict[str, Any]:
    """Everything stored about a job, JSON-ready, for the operations console."""
    try:
        result = ResultCodec.decode(job.result_json)
    except ValueError:
        result = None
    return {
        **summary_dict(job),
        "key": job.key,
        "payload": dict(job.payload),
        "worker": job.worker,
        "availableAt": iso(job.available_at),
        "leaseUntil": iso(job.lease_until),
        "expireAt": iso(job.expire_at),
        "result": result,
    }
