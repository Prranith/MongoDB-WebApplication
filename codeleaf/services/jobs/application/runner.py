"""Running one claimed job to an outcome and recording it."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import Enum
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.contracts.jobs import JobContext, JobError, JobState, JobView
from codeleaf.services.jobs.application.execution import HandlerExecutor
from codeleaf.services.jobs.application.lease import LeaseKeeper
from codeleaf.services.jobs.application.ports import JobStore, SerialLocks, StoreUnavailable
from codeleaf.services.jobs.domain.model import Completion, Job
from codeleaf.services.jobs.domain.policies import RetryPolicy, exhausted
from codeleaf.services.jobs.domain.settings import QueueSettings

log = get_logger(__name__)

#: A job whose serial key is busy goes back in the queue for this long.
BUSY_DELAY_SECONDS = 1.0


class RunStatus(str, Enum):
    DONE = "done"
    FAILED = "failed"
    RETRY = "retry"  # transient failure; back in the queue with backoff
    BUSY = "busy"    # serial key held elsewhere; back in the queue, attempt refunded


@dataclass(frozen=True)
class RunOutcome:
    job: Job
    status: RunStatus
    result: Any = None
    error: JobError | None = None
    finished_at: datetime | None = None

    @property
    def finished(self) -> bool:
        return self.status in (RunStatus.DONE, RunStatus.FAILED)

    def view(self) -> JobView:
        """The finished job as its submitter sees it (even if recording it failed)."""
        state = JobState.DONE if self.status is RunStatus.DONE else JobState.FAILED
        return JobView(id=self.job.id, kind=self.job.kind, state=state, result=self.result, error=self.error,
                       created_at=self.job.created_at, finished_at=self.finished_at)


class JobRunner:
    def __init__(self, store: JobStore, locks: SerialLocks, executor: HandlerExecutor, clock: Clock, *,
                 retry: RetryPolicy | None = None, leases: LeaseKeeper | None = None) -> None:
        self._store = store
        self._locks = locks
        self._executor = executor
        self._clock = clock
        self._retry = retry or RetryPolicy()
        self._leases = leases or LeaseKeeper(store, locks, clock)

    def run(self, job: Job, *, worker: str, settings: QueueSettings, report_progress: bool) -> RunOutcome:
        if job.attempts > settings.max_attempts:  # its previous workers died mid-run
            return self._finish(job, worker, JobState.FAILED, error=exhausted(),
                                last_error="Lease expired on the final attempt")
        if job.serial_key and not self._lock(job, worker, settings):
            self._release(job, worker, delay=BUSY_DELAY_SECONDS, refund_attempt=True)
            return RunOutcome(job, RunStatus.BUSY)
        try:
            return self._execute(job, worker, settings, report_progress)
        finally:
            if job.serial_key:
                self._unlock(job.serial_key, worker)

    def _execute(self, job: Job, worker: str, settings: QueueSettings, report_progress: bool) -> RunOutcome:
        context = JobContext(job_id=job.id, kind=job.kind, payload=job.payload, owner=job.owner,
                             attempt=job.attempts)
        with self._leases.keep(job, worker=worker, lease_seconds=settings.lease_seconds):
            attempt = self._executor.execute(context, report_progress=report_progress)
        if attempt.crash is not None:
            if self._retry.may_retry(job.attempts, settings.max_attempts):
                self._release(job, worker, delay=self._retry.delay(job.attempts), last_error=attempt.crash)
                return RunOutcome(job, RunStatus.RETRY)
            return self._finish(job, worker, JobState.FAILED, error=exhausted(), last_error=attempt.crash)
        if attempt.error is not None:
            return self._finish(job, worker, JobState.FAILED, error=attempt.error)
        return self._finish(job, worker, JobState.DONE, result_json=attempt.result_json, result=attempt.result)

    def _finish(self, job: Job, worker: str, state: JobState, *, result_json: str | None = None,
                result: Any = None, error: JobError | None = None, last_error: str | None = None) -> RunOutcome:
        completion = Completion.of(job, now=self._clock.now(), state=state, result_json=result_json, error=error,
                                   last_error=last_error)
        try:
            if not self._store.finish(job.id, worker=worker, completion=completion):
                log.warning("job_lease_lost", job_id=job.id, kind=job.kind)
        except StoreUnavailable:
            log.warning("job_outcome_not_recorded", job_id=job.id, kind=job.kind, state=state.value)
        status = RunStatus.DONE if state is JobState.DONE else RunStatus.FAILED
        return RunOutcome(job, status, result=result, error=error, finished_at=completion.finished_at)

    def _release(self, job: Job, worker: str, *, delay: float, refund_attempt: bool = False,
                 last_error: str | None = None) -> None:
        now = self._clock.now()
        try:
            self._store.release(job.id, worker=worker, now=now, available_at=now + timedelta(seconds=delay),
                                refund_attempt=refund_attempt, last_error=last_error)
        except StoreUnavailable:  # the lease expires and the job is claimed again
            log.warning("job_release_failed", job_id=job.id, kind=job.kind)

    def _lock(self, job: Job, worker: str, settings: QueueSettings) -> bool:
        now = self._clock.now()
        return self._locks.acquire(job.serial_key or "", owner=worker, now=now,
                                   lease_until=now + timedelta(seconds=settings.lease_seconds))

    def _unlock(self, key: str, worker: str) -> None:
        try:
            self._locks.release(key, owner=worker)
        except StoreUnavailable:  # the lock's lease expires on its own
            log.warning("job_unlock_failed", serial_key=key)
