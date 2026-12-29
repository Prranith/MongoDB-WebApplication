"""The ``JobsAdmin`` use cases: numbers, job lists, retries and live settings."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict, NotFound, ValidationFailed
from codeleaf.common.logging import get_logger
from codeleaf.common.pagination import clamp_limit
from codeleaf.contracts.jobs import JobError, JobState
from codeleaf.services.jobs.application.drainer import Drainer
from codeleaf.services.jobs.application.ports import JobAdminStore, JobStatsReader, JobStore
from codeleaf.services.jobs.application.registry import HandlerRegistry
from codeleaf.services.jobs.application.settings_service import QueueSettingsService
from codeleaf.services.jobs.application.views import detail_dict, summary_dict

log = get_logger(__name__)

MAX_WINDOW_SECONDS = 7 * 24 * 3600
MAX_RECENT = 500
MAX_DRAIN_SECONDS = 30.0
#: Most jobs one bulk retry or cancel changes, and one purge deletes.
MAX_BULK = 500
MAX_PURGE = 10_000
CANCELLED = JobError("JOB_CANCELLED", "An administrator cancelled this job. Please try again.", 409)


class JobsAdminService:
    """Implements ``contracts.jobs.JobsAdmin``. Every value returned is JSON-ready
    (timestamps are ISO-8601 strings)."""

    def __init__(self, store: JobStore, stats: JobStatsReader, admin_store: JobAdminStore,
                 settings: QueueSettingsService, registry: HandlerRegistry, clock: Clock, *,
                 drainer: Drainer | None = None) -> None:
        self._drainer = drainer
        self._store = store
        self._stats = stats
        self._admin_store = admin_store
        self._settings = settings
        self._registry = registry
        self._clock = clock

    def stats(self, window_seconds: int = 3600) -> dict[str, Any]:
        window = max(60, min(int(window_seconds), MAX_WINDOW_SECONDS))
        now = self._clock.now()
        settings = self._settings.current()
        by_state = {state.value: 0 for state in JobState}
        by_state.update(self._stats.counts_by_state())
        recent = self._stats.finished_since(now - timedelta(seconds=window))
        finished = sum(row.count for row in recent)
        oldest = self._stats.oldest_queued_at()
        return {
            "byState": by_state,
            "byKind": self._stats.active_by_kind(),
            "running": self._store.count_running(now=now),
            "queued": by_state[JobState.QUEUED.value],
            "slots": settings.slots,
            "enabled": settings.enabled,
            "avgWaitMs": _weighted(recent, "avg_wait_ms"),
            "avgRunMs": _weighted(recent, "avg_run_ms"),
            "failures": sum(row.count for row in recent if row.state == JobState.FAILED.value),
            "finishedInWindow": finished,
            "throughputPerMinute": round(finished / (window / 60), 2),
            "oldestWaitingSeconds": max(0, int((now - oldest).total_seconds())) if oldest else 0,
            "windowSeconds": window,
            "recentByKind": [{
                "kind": row.kind, "state": row.state, "count": row.count,
                "avgWaitMs": row.avg_wait_ms, "maxWaitMs": row.max_wait_ms,
                "avgRunMs": row.avg_run_ms, "maxRunMs": row.max_run_ms,
            } for row in recent],
            "kinds": self._registry.kinds(),
        }

    def recent(self, *, state: str = "", before: datetime | None = None, limit: int = 100,
               room_id: str = "", owner: str = "") -> list[dict[str, Any]]:
        if state and state not in {s.value for s in JobState}:
            raise ValidationFailed(f"Unknown job state {state!r}", details={"fields": [
                {"field": "state", "message": "Must be one of " + ", ".join(s.value for s in JobState)}]})
        jobs = self._stats.recent(state=state or None, before=before,
                                  limit=clamp_limit(limit, default=100, maximum=MAX_RECENT),
                                  room_id=room_id or None, owner=owner or None)
        return [summary_dict(job) for job in jobs]

    def detail(self, job_id: str) -> dict[str, Any] | None:
        job = self._store.find(job_id)
        return detail_dict(job) if job else None

    def retry(self, job_id: str, *, actor: str) -> dict[str, Any]:
        job = self._admin_store.requeue(job_id, now=self._clock.now(), actor=actor)
        if job is None:
            if self._store.find(job_id) is None:
                raise NotFound("Job not found")
            raise Conflict("Only failed or superseded jobs can be retried", code="JOB_NOT_RETRYABLE")
        log.info("job_retried_by_operator", job_id=job_id, kind=job.kind, actor=actor)
        return detail_dict(job)

    def cancel(self, job_id: str, *, actor: str) -> dict[str, Any]:
        job = self._admin_store.cancel(job_id, now=self._clock.now(), actor=actor, error=CANCELLED)
        if job is None:
            if self._store.find(job_id) is None:
                raise NotFound("Job not found")
            raise Conflict("Only waiting jobs can be cancelled", code="JOB_NOT_CANCELLABLE")
        log.info("job_cancelled_by_operator", job_id=job_id, kind=job.kind, actor=actor)
        return detail_dict(job)

    def cancel_waiting(self, *, kind: str = "", limit: int, actor: str) -> int:
        ids = self._admin_store.ids_in_state(JobState.QUEUED.value, kind=kind or None, limit=_bulk(limit),
                                             newest_first=False)
        now = self._clock.now()
        count = sum(self._admin_store.cancel(job_id, now=now, actor=actor, error=CANCELLED) is not None
                    for job_id in ids)
        log.info("jobs_cancelled_by_operator", count=count, kind=kind, actor=actor)
        return count

    def retry_failed(self, *, kind: str = "", limit: int, actor: str) -> int:
        ids = self._admin_store.ids_in_state(JobState.FAILED.value, kind=kind or None, limit=_bulk(limit),
                                             newest_first=True)
        now = self._clock.now()
        count = sum(self._admin_store.requeue(job_id, now=now, actor=actor) is not None for job_id in ids)
        log.info("jobs_retried_by_operator", count=count, kind=kind, actor=actor)
        return count

    def purge_finished(self, *, older_than: timedelta, states: tuple[str, ...], limit: int, actor: str) -> int:
        finished = {state.value for state in JobState if state.finished}
        if not states or not set(states) <= finished:
            raise ValidationFailed(f"states must be among {', '.join(sorted(finished))}", details={"field": "states"})
        count = self._admin_store.delete_finished(before=self._clock.now() - max(older_than, timedelta(0)),
                                                  states=states, limit=max(1, min(limit, MAX_PURGE)))
        log.info("jobs_purged_by_operator", count=count, actor=actor)
        return count

    def drain(self, *, seconds: float, actor: str) -> dict[str, Any]:
        """Run waiting jobs on this instance now, for up to ``seconds`` (an operator's nudge)."""
        if self._drainer is None:
            raise Conflict("This instance cannot run queued jobs", code="DRAIN_UNAVAILABLE")
        window = max(0.5, min(float(seconds), MAX_DRAIN_SECONDS))
        before = self._stats.counts_by_state().get(JobState.QUEUED.value, 0)
        ran = self._drainer.drain(seconds=window)
        after = self._stats.counts_by_state().get(JobState.QUEUED.value, 0)
        log.info("job_queue_drained_by_operator", actor=actor, ran=ran, queued_before=before, queued_after=after)
        return {"ran": ran, "queuedBefore": before, "queuedAfter": after, "seconds": window}

    def settings(self) -> dict[str, Any]:
        return self._settings.describe()

    def update_settings(self, changes: Mapping[str, Any], *, actor: str) -> dict[str, Any]:
        updated = self._settings.update(changes, actor=actor)
        log.info("job_queue_settings_changed", actor=actor, changes=dict(changes))
        return updated


def _bulk(limit: int) -> int:
    return max(1, min(int(limit), MAX_BULK))


def _weighted(rows, attribute: str) -> int:
    total = sum(row.count for row in rows)
    if not total:
        return 0
    return int(sum(getattr(row, attribute) * row.count for row in rows) / total)
