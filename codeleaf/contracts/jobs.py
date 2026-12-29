"""Durable job queue shared by every instance. Provided by ``services.jobs``.

Services register handlers for job kinds at start-up and submit jobs. A
submission runs right away when capacity allows and the caller gets the
result inline; otherwise the caller gets a queued job to poll at
``GET /api/v1/jobs/{id}``. Handlers run at least once: make them idempotent.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import Enum, IntEnum
from typing import Any, Callable, Mapping, Protocol


class Priority(IntEnum):
    """Lower runs first."""

    INTERACTIVE = 0  # a user is waiting on the screen (runs, queries)
    BACKGROUND = 1   # results may arrive a little later (grading)


class JobState(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    SUPERSEDED = "superseded"

    @property
    def finished(self) -> bool:
        return self in (JobState.DONE, JobState.FAILED, JobState.SUPERSEDED)


@dataclass(frozen=True)
class JobSpec:
    kind: str
    payload: Mapping[str, Any]
    owner: str                          # caller subject, e.g. "user:<id>"
    priority: Priority = Priority.INTERACTIVE
    serial_key: str | None = None       # jobs with the same key never run concurrently
    supersede_scope: str | None = None  # a newer job in the scope cancels older queued ones
    dedupe_key: str | None = None       # resubmitting the same key returns the existing job
    meta: Mapping[str, Any] = field(default_factory=dict)  # for operators; not given to handlers


@dataclass(frozen=True)
class JobError:
    code: str
    message: str
    status: int = 500


@dataclass(frozen=True)
class JobView:
    id: str
    kind: str
    state: JobState
    result: Any = None
    error: JobError | None = None
    position: int | None = None
    created_at: datetime | None = None
    finished_at: datetime | None = None
    estimated_wait_seconds: int | None = None  # while queued: when it should start, from now


@dataclass(frozen=True)
class JobContext:
    job_id: str
    kind: str
    payload: Mapping[str, Any]
    owner: str
    attempt: int


class JobRejected(Exception):
    """Raised by a handler for a failure that retrying cannot fix."""

    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


#: A handler returns a JSON-serialisable result. Raising ``JobRejected`` or a
#: ``codeleaf.common.errors.AppError`` fails the job without retry; any other
#: exception is retried up to the configured attempt limit.
JobHandler = Callable[[JobContext], Any]


class JobHandlerRegistry(Protocol):
    def register(self, kind: str, handler: JobHandler) -> None: ...


class JobQueue(Protocol):
    def submit(self, spec: JobSpec, *, wait_seconds: float = 25.0) -> JobView:
        """Enqueue; run now if a slot is free; wait up to ``wait_seconds``."""

    def get(self, job_id: str, *, owner: str) -> JobView:
        """Raises ``NotFound`` unless ``owner`` submitted the job."""

    def drain(self, *, seconds: float = 10.0) -> int:
        """Run queued jobs for up to ``seconds``; returns how many finished."""


class JobsAdmin(Protocol):
    def stats(self, window_seconds: int = 3600) -> dict[str, Any]: ...

    def recent(self, *, state: str = "", before: datetime | None = None, limit: int = 100,
               room_id: str = "", owner: str = "") -> list[dict[str, Any]]:
        """Newest first; ``room_id`` matches ``meta.roomId``, ``owner`` the submitting subject."""

    def detail(self, job_id: str) -> dict[str, Any] | None: ...

    def retry(self, job_id: str, *, actor: str) -> dict[str, Any]: ...

    def cancel(self, job_id: str, *, actor: str) -> dict[str, Any]:
        """Stop a job that is still waiting: it ends as failed with code ``JOB_CANCELLED``. Raises ``Conflict``
        once it has started (a running program is never cut off)."""

    def cancel_waiting(self, *, kind: str = "", limit: int, actor: str) -> int:
        """Cancel up to ``limit`` waiting jobs, oldest first; returns how many."""

    def retry_failed(self, *, kind: str = "", limit: int, actor: str) -> int:
        """Queue up to ``limit`` failed jobs again, newest first; returns how many."""

    def purge_finished(self, *, older_than: timedelta, states: tuple[str, ...], limit: int, actor: str) -> int:
        """Delete up to ``limit`` finished jobs (done, failed, superseded) that ended before then."""

    def settings(self) -> dict[str, Any]: ...

    def update_settings(self, changes: Mapping[str, Any], *, actor: str) -> dict[str, Any]: ...

    def drain(self, *, seconds: float, actor: str) -> dict[str, Any]:
        """Run waiting jobs now for up to ``seconds``: ``{"ran", "queuedBefore", "queuedAfter"}``."""


def http_outcome(view: JobView) -> tuple[int, Any]:
    """How a job view maps onto an HTTP status and body (framework-free).

    done -> (200, result) | queued/running -> (202, {"job": ...}) |
    failed -> (error status, error envelope) | superseded -> (409, envelope)
    """
    if view.state is JobState.DONE:
        return 200, view.result
    if view.state is JobState.FAILED:
        error = view.error or JobError("JOB_FAILED", "The job failed")
        return error.status, {"error": {"code": error.code, "message": error.message}}
    if view.state is JobState.SUPERSEDED:
        return 409, {"error": {"code": "JOB_SUPERSEDED", "message": "A newer request replaced this one"}}
    job: dict[str, Any] = {"id": view.id, "state": view.state.value, "position": view.position}
    if view.estimated_wait_seconds is not None:
        job["estimatedWaitSeconds"] = view.estimated_wait_seconds
    return 202, {"job": job}
