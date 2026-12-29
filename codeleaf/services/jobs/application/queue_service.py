"""The ``JobQueue`` use cases: submit, wait, poll, drain."""

from __future__ import annotations

import time
from collections.abc import Callable

from codeleaf.common import progress
from codeleaf.common.clock import Clock
from codeleaf.common.errors import NotFound
from codeleaf.common.logging import get_logger
from codeleaf.contracts.jobs import JobSpec, JobState, JobView
from codeleaf.services.jobs.application.drainer import Drainer
from codeleaf.services.jobs.application.inline import InlineRunner
from codeleaf.services.jobs.application.ports import DuplicateJob, JobStore, Sleeper, StoreUnavailable
from codeleaf.services.jobs.application.pulse import WaitEstimator
from codeleaf.services.jobs.application.registry import HandlerRegistry
from codeleaf.services.jobs.application.runner import RunStatus
from codeleaf.services.jobs.application.settings_service import QueueSettingsService
from codeleaf.services.jobs.application.views import job_view
from codeleaf.services.jobs.domain.model import Job, JobIdGenerator
from codeleaf.services.jobs.domain.policies import unknown_kind

log = get_logger(__name__)


class JobQueueService:
    """Implements ``contracts.jobs.JobQueue``.

    ``submit`` stores the job and then, in the caller's thread, runs it if a
    slot is free. While it waits for its own job it helps drain others, so a
    single instance keeps making progress without any worker process.
    """

    MIN_POLL_SECONDS = 0.05
    MAX_POLL_SECONDS = 0.5

    def __init__(self, store: JobStore, drainer: Drainer, inline: InlineRunner, settings: QueueSettingsService,
                 registry: HandlerRegistry, ids: JobIdGenerator, clock: Clock, *,
                 sleeper: Sleeper = time.sleep, estimator: WaitEstimator | None = None) -> None:
        self._store = store
        self._drainer = drainer
        self._inline = inline
        self._settings = settings
        self._registry = registry
        self._ids = ids
        self._clock = clock
        self._sleep = sleeper
        self._estimator = estimator

    # JobQueue ---------------------------------------------------------------
    def submit(self, spec: JobSpec, *, wait_seconds: float = 25.0) -> JobView:
        if not self._settings.current().enabled:
            return self._inline.run(spec)
        try:
            job = self._enqueue(spec)
        except StoreUnavailable:
            log.warning("job_store_unavailable_running_inline", kind=spec.kind)
            return self._inline.run(spec)
        if job.state.finished:
            return job_view(job)
        try:
            return self._await(job, wait_seconds=max(0.0, wait_seconds))
        except StoreUnavailable:
            log.warning("job_store_unavailable_while_waiting", job_id=job.id, kind=job.kind)
            return job_view(job)

    def get(self, job_id: str, *, owner: str) -> JobView:
        return self._view(self._owned(job_id, owner))

    def drain(self, *, seconds: float = 10.0) -> int:
        return self._drainer.drain(seconds=seconds)

    # For the HTTP poll -------------------------------------------------------
    def poll(self, job_id: str, *, owner: str, seconds: float | None = None) -> JobView:
        """``get``, after briefly helping the queue along (this job first)."""
        job = self._owned(job_id, owner)
        if not job.state.finished:
            window = self._settings.start_window_seconds if seconds is None else seconds
            self._drainer.drain(seconds=window, prefer=job.id)
            job = self._store.find(job.id) or job
        return self._view(job)

    # Internals ----------------------------------------------------------------
    def _enqueue(self, spec: JobSpec) -> Job:
        job = Job.new(spec, job_id=self._ids.next(), now=self._clock.now())
        if not self._registry.has(spec.kind):
            job = job.rejected(unknown_kind(spec.kind), now=job.created_at)
        try:
            self._store.insert(job)
        except DuplicateJob:
            existing = self._store.find_by_key(job.key)
            if existing is not None:
                return existing
            self._store.insert(job)  # the earlier job expired in between
        if job.supersede_scope and job.state is JobState.QUEUED:
            self._store.supersede_older(job, now=job.created_at)
        return job

    def _await(self, job: Job, *, wait_seconds: float) -> JobView:
        deadline = self._clock.monotonic() + wait_seconds
        slept = 0.0
        interval = self.MIN_POLL_SECONDS
        skip: set[str] = set()
        waiting = _WaitReport(self._view, self._clock)
        while True:
            # Others' jobs are only started while this caller still has time.
            outcome = self._drainer.step(prefer=job.id, allow_others=self._clock.monotonic() < deadline,
                                         exclude=skip)
            if outcome is not None and outcome.job.id == job.id and outcome.finished:
                return outcome.view()
            if outcome is not None and outcome.status is RunStatus.BUSY and outcome.job.id != job.id:
                skip.add(outcome.job.id)
            job = self._store.find(job.id) or job
            remaining = deadline - self._clock.monotonic()
            # ``slept`` bounds the wait even if the clock does not move (tests).
            if job.state.finished or remaining <= 0 or slept >= wait_seconds:
                return self._view(job)
            if outcome is None or outcome.status is RunStatus.BUSY:
                waiting.report(job)
                pause = min(interval, remaining, wait_seconds - slept)
                self._sleep(pause)
                slept += pause
                interval = min(interval * 2, self.MAX_POLL_SECONDS)

    def _owned(self, job_id: str, owner: str) -> Job:
        job = self._store.find(job_id)
        if job is None or not owner or job.owner != owner:
            raise NotFound("Job not found")
        return job

    def _view(self, job: Job) -> JobView:
        if job.state is not JobState.QUEUED:
            return job_view(job)
        position = self._store.position(job)
        estimate = self._estimator.seconds(position) if self._estimator else None
        return job_view(job, position=position, estimated_wait_seconds=estimate)


class _WaitReport:
    """Tells the caller's progress stream where its waiting job stands, once per change.

    Finding the place in the queue is a database query, so it is looked up every
    ``PLACE_SECONDS`` and not on every pass of the waiting loop.
    """

    PLACE_SECONDS = 2.5

    def __init__(self, view: Callable[[Job], JobView], clock: Clock) -> None:
        self._view = view
        self._clock = clock
        self._place_due = float("-inf")
        self._last: tuple[str, int | None] | None = None

    def report(self, job: Job) -> None:
        if not progress.active():
            return
        label, wait = "Running on the server", None
        if job.state is JobState.QUEUED:
            now = self._clock.monotonic()
            if now < self._place_due:
                return
            self._place_due = now + self.PLACE_SECONDS
            view = self._view(job)
            ahead, wait = view.position or 0, view.estimated_wait_seconds
            label = (f"Queued: {ahead} job{'' if ahead == 1 else 's'} ahead of yours" if ahead
                     else "Queued: first in line")
        if (label, wait) != self._last:
            self._last = (label, wait)
            progress.report(0.03, label, f"about {wait} s" if wait is not None else "", stage="queue",
                            wait_seconds=wait)
