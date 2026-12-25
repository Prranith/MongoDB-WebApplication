"""Test doubles for the execution service."""

from __future__ import annotations

import itertools
import threading
from collections.abc import Callable
from typing import Any

from codeleaf.common.errors import AppError, NotFound
from codeleaf.contracts.execution import CaseResult, CaseStatus, Language
from codeleaf.contracts.jobs import JobContext, JobError, JobHandler, JobRejected, JobSpec, JobState, JobView
from codeleaf.services.execution.application.ports import RunJob


class InlineJobQueue:
    """``JobQueue`` + ``JobHandlerRegistry`` that runs handlers inline.

    ``hold = True`` leaves submissions queued (to exercise the 202 path).
    """

    def __init__(self) -> None:
        self.handlers: dict[str, JobHandler] = {}
        self.submitted: list[JobSpec] = []
        self.hold = False
        self._views: dict[str, tuple[str, JobView]] = {}
        self._ids = itertools.count(1)

    def register(self, kind: str, handler: JobHandler) -> None:
        self.handlers[kind] = handler

    def submit(self, spec: JobSpec, *, wait_seconds: float = 25.0) -> JobView:
        self.submitted.append(spec)
        job_id = f"job-{next(self._ids)}"
        if self.hold:
            view = JobView(id=job_id, kind=spec.kind, state=JobState.QUEUED, position=1)
        else:
            view = self._run(job_id, spec)
        self._views[job_id] = (spec.owner, view)
        return view

    def get(self, job_id: str, *, owner: str) -> JobView:
        stored = self._views.get(job_id)
        if stored is None or stored[0] != owner:
            raise NotFound("Job not found")
        return stored[1]

    def drain(self, *, seconds: float = 10.0) -> int:
        return 0

    def _run(self, job_id: str, spec: JobSpec) -> JobView:
        context = JobContext(job_id=job_id, kind=spec.kind, payload=dict(spec.payload), owner=spec.owner, attempt=1)
        try:
            result = self.handlers[spec.kind](context)
        except JobRejected as exc:
            return JobView(id=job_id, kind=spec.kind, state=JobState.FAILED,
                           error=JobError(exc.code, exc.message, exc.status))
        except AppError as exc:
            return JobView(id=job_id, kind=spec.kind, state=JobState.FAILED,
                           error=JobError(exc.code, exc.message, exc.status))
        return JobView(id=job_id, kind=spec.kind, state=JobState.DONE, result=result)


class FakeRunner:
    """A ``LanguageRunner`` whose behaviour each test scripts."""

    def __init__(self, *languages: Language, engine: str = "fake",
                 behaviour: Callable[[RunJob], list[CaseResult]] | None = None, warm: bool = True) -> None:
        self.languages = tuple(languages) or (Language.PYTHON,)
        self.engine = engine
        self.behaviour = behaviour or echo
        self.jobs: list[RunJob] = []
        self.prepared = threading.Event()
        self.release = threading.Event()
        self.release.set()
        self.prepare_calls = 0
        self.warm = warm
        self._ready = False

    def run(self, job: RunJob) -> list[CaseResult]:
        self.jobs.append(job)
        return self.behaviour(job)

    def ready(self) -> bool:
        return self._ready

    def prepare(self) -> None:
        self.prepare_calls += 1
        self.release.wait(5)
        self._ready = True
        self.prepared.set()

    def warm_by_default(self) -> bool:
        return self.warm


def echo(job: RunJob) -> list[CaseResult]:
    return [CaseResult(status=CaseStatus.OK, stdout=stdin.upper(), engine="fake") for stdin in job.stdins]


def raising(error: BaseException) -> Callable[[RunJob], Any]:
    def behaviour(job: RunJob) -> Any:
        raise error

    return behaviour
