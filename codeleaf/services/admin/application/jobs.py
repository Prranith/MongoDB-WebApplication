"""Console use cases for the job queue (backed by ``JobsAdmin``)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta
from typing import Any

from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.contracts.jobs import JobState
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.people import AccountNames, user_id_of
from codeleaf.services.admin.domain.model import AdminActor
from codeleaf.services.admin.domain.timeline import CREATED_AT_KEYS, TimePage

JOB_TIME_KEYS = CREATED_AT_KEYS
JOB_STATES = tuple(state.value for state in JobState)
DRAIN_SECONDS = 10.0
BULK_ACTIONS = ("retry", "cancel")
MAX_BULK_IDS = 100
MAX_BULK_JOBS = 500


class JobAdministration:
    def __init__(self, collaborators: Collaborators, auditor: Auditor, names: AccountNames) -> None:
        self._c = collaborators
        self._auditor = auditor
        self._names = names

    def list(self, *, state: str = "", before: datetime | None = None, limit: int = 50) -> TimePage:
        if state and state not in JOB_STATES:
            raise ValidationFailed(f"state must be one of {', '.join(JOB_STATES)}")
        rows = self._c.jobs.require().recent(state=state, before=before, limit=limit + 1)
        rows = self._names.attach(rows, id_of=lambda job: user_id_of(job.get("owner")))
        return TimePage.from_overfetch(rows, limit, JOB_TIME_KEYS)

    def stats(self, window_seconds: int) -> dict[str, Any]:
        return self._c.jobs.require().stats(window_seconds)

    def detail(self, job_id: str) -> dict[str, Any]:
        detail = self._c.jobs.require().detail(job_id)
        if detail is None:
            raise NotFound("Job not found")
        return self._names.attach([detail], id_of=lambda job: user_id_of(job.get("owner")))[0]

    def retry(self, actor: AdminActor, job_id: str) -> dict[str, Any]:
        jobs = self._c.jobs.require()
        return self._auditor.perform(actor, "job.retry", job_id, lambda: jobs.retry(job_id, actor=actor.email))

    def cancel(self, actor: AdminActor, job_id: str) -> dict[str, Any]:
        jobs = self._c.jobs.require()
        return self._auditor.perform(actor, "job.cancel", job_id, lambda: jobs.cancel(job_id, actor=actor.email),
                                     metadata={"before": {"state": "queued"}},
                                     describe=lambda job: {"after": {"state": job.get("state")}})

    def bulk(self, actor: AdminActor, action: str, *, ids: Sequence[str] = (), kind: str = "",
             limit: int = 100) -> dict[str, Any]:
        """Retry failed or cancel waiting jobs: the named ones, or up to ``limit`` (of one ``kind``)."""
        if action not in BULK_ACTIONS:
            raise ValidationFailed(f"action must be one of {', '.join(BULK_ACTIONS)}")
        if len(ids) > MAX_BULK_IDS or not 1 <= limit <= MAX_BULK_JOBS:
            raise ValidationFailed(f"At most {MAX_BULK_IDS} named jobs, or {MAX_BULK_JOBS} by kind, at a time")
        jobs = self._c.jobs.require()
        if ids:
            one = jobs.retry if action == "retry" else jobs.cancel
            return self._auditor.perform_each(actor, f"job.{action}", ids,
                                              lambda job_id: one(job_id, actor=actor.email)).view()
        many = jobs.retry_failed if action == "retry" else jobs.cancel_waiting
        count = self._auditor.perform(actor, f"queue.{action}_all", kind or "queue",
                                      lambda: many(kind=kind, limit=limit, actor=actor.email),
                                      metadata={"kind": kind, "limit": limit}, describe=lambda n: {"jobs": n})
        return {"count": count}

    def purge(self, actor: AdminActor, *, older_than_hours: float, states: Sequence[str], limit: int) -> int:
        jobs = self._c.jobs.require()
        return self._auditor.perform(
            actor, "queue.purge", "queue",
            lambda: jobs.purge_finished(older_than=timedelta(hours=older_than_hours), states=tuple(states),
                                        limit=limit, actor=actor.email),
            metadata={"olderThanHours": older_than_hours, "states": list(states), "limit": limit},
            describe=lambda n: {"jobs": n})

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
        before = jobs.settings()
        return self._auditor.perform(actor, "queue.update_settings", "queue",
                                     lambda: jobs.update_settings(dict(changes), actor=actor.email),
                                     metadata={"changes": dict(changes),
                                               "before": {name: before.get(name) for name in changes}})
