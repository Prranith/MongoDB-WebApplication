"""Console use cases for the job queue (backed by ``JobsAdmin``)."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any

from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.contracts.jobs import JobState
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.domain.model import AdminActor
from codeleaf.services.admin.domain.timeline import CREATED_AT_KEYS, TimePage

JOB_TIME_KEYS = CREATED_AT_KEYS
JOB_STATES = tuple(state.value for state in JobState)
DRAIN_SECONDS = 10.0


class JobAdministration:
    def __init__(self, collaborators: Collaborators, auditor: Auditor) -> None:
        self._c = collaborators
        self._auditor = auditor

    def list(self, *, state: str = "", before: datetime | None = None, limit: int = 50) -> TimePage:
        if state and state not in JOB_STATES:
            raise ValidationFailed(f"state must be one of {', '.join(JOB_STATES)}")
        rows = self._c.jobs.require().recent(state=state, before=before, limit=limit + 1)
        return TimePage.from_overfetch(rows, limit, JOB_TIME_KEYS)

    def stats(self, window_seconds: int) -> dict[str, Any]:
        return self._c.jobs.require().stats(window_seconds)

    def detail(self, job_id: str) -> dict[str, Any]:
        detail = self._c.jobs.require().detail(job_id)
        if detail is None:
            raise NotFound("Job not found")
        return detail

    def retry(self, actor: AdminActor, job_id: str) -> dict[str, Any]:
        jobs = self._c.jobs.require()
        return self._auditor.perform(actor, "job.retry", job_id, lambda: jobs.retry(job_id, actor=actor.email))

    def drain(self, actor: AdminActor) -> dict[str, Any]:
        """Run waiting jobs now: this instance works through the queue for a few seconds."""
        jobs = self._c.jobs.require()
        return self._auditor.perform(actor, "queue.drain", "queue",
                                     lambda: jobs.drain(seconds=DRAIN_SECONDS, actor=actor.email),
                                     describe=lambda outcome: {"ran": outcome.get("ran", 0)})

    def queue_settings(self) -> dict[str, Any]:
        return self._c.jobs.require().settings()

    def update_queue_settings(self, actor: AdminActor, changes: Mapping[str, Any]) -> dict[str, Any]:
        if not changes:
            raise ValidationFailed("Provide at least one setting to change")
        jobs = self._c.jobs.require()
        return self._auditor.perform(actor, "queue.update_settings", "queue",
                                     lambda: jobs.update_settings(dict(changes), actor=actor.email),
                                     metadata={"changes": dict(changes)})
