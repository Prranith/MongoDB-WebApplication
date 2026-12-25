"""Running a job immediately, without the queue.

Used when operators switch the queue off, and as the degraded path when the
job store cannot be reached: the caller still gets an answer. Nothing is
stored, so there is no retry and the job cannot be polled afterwards.
"""

from __future__ import annotations

from codeleaf.common.clock import Clock
from codeleaf.contracts.jobs import JobContext, JobSpec, JobState, JobView
from codeleaf.services.jobs.application.execution import HandlerExecutor
from codeleaf.services.jobs.domain.model import JobIdGenerator
from codeleaf.services.jobs.domain.policies import exhausted


class InlineRunner:
    def __init__(self, executor: HandlerExecutor, ids: JobIdGenerator, clock: Clock) -> None:
        self._executor = executor
        self._ids = ids
        self._clock = clock

    def run(self, spec: JobSpec) -> JobView:
        job_id = self._ids.next()
        created = self._clock.now()
        context = JobContext(job_id=job_id, kind=spec.kind, payload=spec.payload, owner=spec.owner, attempt=1)
        attempt = self._executor.execute(context, report_progress=True)
        finished = self._clock.now()
        if attempt.succeeded:
            return JobView(id=job_id, kind=spec.kind, state=JobState.DONE, result=attempt.result,
                           created_at=created, finished_at=finished)
        return JobView(id=job_id, kind=spec.kind, state=JobState.FAILED, error=attempt.error or exhausted(),
                       created_at=created, finished_at=finished)
