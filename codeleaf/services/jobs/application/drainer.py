"""Claiming and running queued work in the calling thread.

There is no worker process: requests that are already open (a submission
waiting for its result, a job poll, the drain webhook) take turns running
queued jobs while fewer than ``slots`` jobs are running across all instances.
"""

from __future__ import annotations

from datetime import timedelta

from codeleaf.common.clock import Clock
from codeleaf.common.ids import short_hex
from codeleaf.services.jobs.application.ports import JobStore
from codeleaf.services.jobs.application.runner import JobRunner, RunOutcome, RunStatus
from codeleaf.services.jobs.application.settings_service import QueueSettingsService


class WorkerTokens:
    """Lease tokens: which instance, and which run on it, holds a job."""

    def __init__(self, instance_id: str) -> None:
        self._instance = instance_id

    def next(self) -> str:
        return f"{self._instance}:{short_hex(8)}"


class Drainer:
    def __init__(self, store: JobStore, runner: JobRunner, settings: QueueSettingsService, clock: Clock,
                 tokens: WorkerTokens, *, enabled: bool = True) -> None:
        self._enabled = enabled
        self._store = store
        self._runner = runner
        self._settings = settings
        self._clock = clock
        self._tokens = tokens

    def step(self, *, prefer: str | None = None, allow_others: bool = True,
             exclude: set[str] | frozenset[str] = frozenset()) -> RunOutcome | None:
        """Run one job if a slot is free: ``prefer`` first, else the next in line.

        Returns None when every slot is taken, nothing is runnable, or this
        deployment does not run jobs (``CODELEAF_RUN_JOBS=0``).
        """
        if not self._enabled:
            return None
        settings = self._settings.current()
        now = self._clock.now()
        if self._store.count_running(now=now) >= settings.slots:
            return None
        worker = self._tokens.next()
        lease_until = now + timedelta(seconds=settings.lease_seconds)
        job = self._store.claim(worker=worker, now=now, lease_until=lease_until, job_id=prefer) if prefer else None
        own = job is not None
        if job is None and allow_others:
            job = self._store.claim(worker=worker, now=now, lease_until=lease_until, exclude=exclude)
        if job is None:
            return None
        return self._runner.run(job, worker=worker, settings=settings, report_progress=own)

    def drain(self, *, seconds: float, prefer: str | None = None) -> int:
        """Run jobs until ``seconds`` have passed (a job is only *started*
        inside the window), slots are full or nothing is runnable. Stops early
        once ``prefer`` has finished. Returns how many jobs finished."""
        started = self._clock.monotonic()
        finished = 0
        skip: set[str] = set()
        while self._clock.monotonic() - started < seconds:
            outcome = self.step(prefer=prefer, exclude=skip)
            if outcome is None:
                break
            if outcome.status is RunStatus.BUSY:
                skip.add(outcome.job.id)
                continue
            if outcome.finished:
                finished += 1
                if outcome.job.id == prefer:
                    break
        return finished
