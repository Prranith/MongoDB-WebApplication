"""What the jobs use cases need from the outside world."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

from codeleaf.common.errors import ServiceUnavailable
from codeleaf.contracts.jobs import JobError
from codeleaf.services.jobs.domain.estimate import QueueActivity
from codeleaf.services.jobs.domain.model import Completion, Job


class StoreUnavailable(ServiceUnavailable):
    """The job store cannot be reached. Submissions degrade to inline runs."""

    def __init__(self, message: str = "The job queue is unavailable, please retry") -> None:
        super().__init__(message)


class DuplicateJob(Exception):
    """A job with the same dedupe key already exists."""


class JobStore(Protocol):
    """Atomic job state transitions. Every method may raise ``StoreUnavailable``."""

    def insert(self, job: Job) -> None:
        """Store a new job; raises ``DuplicateJob`` if its key is taken."""

    def find(self, job_id: str) -> Job | None: ...

    def find_by_key(self, key: str) -> Job | None: ...

    def supersede_older(self, newer: Job, *, now: datetime) -> int:
        """Mark queued jobs in ``newer``'s scope created no later than it as superseded."""

    def count_running(self, *, now: datetime) -> int:
        """Running jobs whose lease is still live."""

    def position(self, job: Job) -> int:
        """Queued jobs that will be claimed before ``job``."""

    def claim(self, *, worker: str, now: datetime, lease_until: datetime, job_id: str | None = None,
              exclude: Iterable[str] = ()) -> Job | None:
        """Atomically take the next runnable job (queued and available, or
        running with an expired lease), ordered by priority then age."""

    def finish(self, job_id: str, *, worker: str, completion: Completion) -> bool:
        """Record the outcome if ``worker`` still holds the job."""

    def release(self, job_id: str, *, worker: str, now: datetime, available_at: datetime,
                refund_attempt: bool = False, last_error: str | None = None) -> bool:
        """Put a running job back in the queue (retry later / lock busy)."""

    def renew(self, job_id: str, *, worker: str, lease_until: datetime) -> bool:
        """Extend a running job's lease if ``worker`` still holds it."""


@dataclass(frozen=True)
class FinishedSummary:
    kind: str
    state: str
    count: int
    avg_wait_ms: int
    max_wait_ms: int
    avg_run_ms: int
    max_run_ms: int


class JobStatsReader(Protocol):
    """Read models for operators."""

    def counts_by_state(self) -> dict[str, int]: ...

    def active_by_kind(self) -> dict[str, dict[str, int]]:
        """kind -> {state: count} for queued and running jobs."""

    def finished_since(self, since: datetime) -> list[FinishedSummary]: ...

    def oldest_queued_at(self) -> datetime | None: ...

    def recent(self, *, state: str | None, before: datetime | None, limit: int, room_id: str | None = None,
               owner: str | None = None) -> list[Job]:
        """Newest first; ``room_id`` matches ``meta.roomId``."""


class QueueActivityReader(Protocol):
    def activity(self, *, now: datetime, since: datetime) -> QueueActivity:
        """Queued and running jobs, and the averages of those finished since ``since``, in one query."""


class JobAdminStore(Protocol):
    def requeue(self, job_id: str, *, now: datetime, actor: str) -> Job | None:
        """Failed/superseded -> queued with attempts reset; None if not eligible."""

    def cancel(self, job_id: str, *, now: datetime, actor: str, error: JobError) -> Job | None:
        """Queued -> failed with ``error``; None if it is not (or no longer) queued."""

    def ids_in_state(self, state: str, *, kind: str | None, limit: int, newest_first: bool) -> list[str]: ...

    def delete_finished(self, *, before: datetime, states: Iterable[str], limit: int) -> int:
        """Delete jobs in ``states`` that finished before ``before``, oldest first."""


class SerialLocks(Protocol):
    def acquire(self, key: str, *, owner: str, now: datetime, lease_until: datetime) -> bool:
        """True if ``owner`` now holds ``key``; False if someone else does."""

    def renew(self, key: str, *, owner: str, lease_until: datetime) -> bool:
        """Extend ``owner``'s hold on ``key``; False if it no longer holds it."""

    def release(self, key: str, *, owner: str) -> None: ...


class SettingsStore(Protocol):
    def overrides(self) -> dict[str, Any]: ...

    def update(self, changes: dict[str, Any], *, actor: str = "") -> dict[str, Any]: ...


class Sleeper(Protocol):
    def __call__(self, seconds: float) -> None: ...
