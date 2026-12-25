"""Running code during the exam (never a grade) and preparing expected outputs: the HTTP side.

Every run goes through the job queue as ``exam.run``; the job is handled by
:class:`~.run_jobs.RunJobHandler`.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from codeleaf.common.errors import PayloadTooLarge, ValidationFailed
from codeleaf.common.security import Principal
from codeleaf.contracts.assessment import TemplateType
from codeleaf.contracts.execution import CodeExecutor
from codeleaf.contracts.jobs import JobQueue, JobSpec, JobView, Priority
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.payloads import RunJobPayload, RunOp
from codeleaf.services.exam.domain.lifecycle import Operation
from codeleaf.services.exam.domain.paper import MAX_CODE_CHARS, MAX_TEST_CASES, Question
from codeleaf.services.exam.domain.submission import parse_language

RUN_JOB = "exam.run"
MAX_STDINS = 20
MAX_STDIN_CHARS = 64 * 1024
RUN_MODES = (RunOp.SAMPLES.value, RunOp.CUSTOM.value)


class Runs:
    """Checks a run request, queues it, and warms the runtimes up."""

    def __init__(self, access: ExamAccess, jobs: JobQueue, executor: Callable[[], CodeExecutor | None], *,
                 wait_seconds: float, warmup_seconds: float) -> None:
        self._access = access
        self._jobs = jobs
        self._executor = executor
        self._wait = wait_seconds
        self._warmup_seconds = warmup_seconds

    def run(self, room_id: str, principal: Principal, *, question_id: str, language: str, code: str, mode: str,
            stdins: list[str]) -> JobView:
        viewer = self._access.as_worker(room_id, principal, Operation.RUN)
        question = _coding(viewer.exam.paper.question(question_id))
        lang = question.coding.require_language(parse_language(language))
        if mode not in RUN_MODES:
            raise ValidationFailed("mode must be 'samples' or 'custom'")
        if len(code) > MAX_CODE_CHARS:
            raise PayloadTooLarge("Code must be smaller than 100 KB")
        op = RunOp(mode)
        if op is RunOp.CUSTOM:
            _check_stdins(stdins)
        actor = "mentor" if viewer.is_mentor else viewer.participant.student_id
        payload = RunJobPayload(op=op, room_id=viewer.exam.room_id, question_id=question.id, language=lang.value,
                                code=code, stdins=tuple(stdins) if op is RunOp.CUSTOM else ())
        return self._jobs.submit(JobSpec(
            kind=RUN_JOB, owner=principal.subject, priority=Priority.INTERACTIVE, payload=payload.to_payload(),
            serial_key=f"{viewer.exam.room_id}|{actor}",
            meta={"roomId": viewer.exam.room_id, "questionId": question.id, "language": lang.value, "mode": mode},
        ), wait_seconds=self._wait)

    def expected_outputs(self, room_id: str, principal: Principal, *, language: str, editorial_code: str,
                         template_type: str, driver_code: str, inputs: list[str]) -> JobView:
        exam = self._access.as_mentor(room_id, principal)
        lang = parse_language(language)
        if not inputs or len(inputs) > MAX_TEST_CASES:
            raise ValidationFailed(f"Give 1-{MAX_TEST_CASES} inputs")
        if any(len(i) > MAX_STDIN_CHARS for i in inputs):
            raise PayloadTooLarge("An input is larger than 64 KB")
        if max(len(editorial_code), len(driver_code)) > MAX_CODE_CHARS:
            raise PayloadTooLarge("Code must be smaller than 100 KB")
        try:
            template = TemplateType(template_type or TemplateType.SCRATCH.value)
        except ValueError as exc:
            raise ValidationFailed("Unknown template type") from exc
        return self._jobs.submit(JobSpec(
            kind=RUN_JOB, owner=principal.subject, priority=Priority.INTERACTIVE,
            payload=RunJobPayload(op=RunOp.EXPECTED, room_id=exam.room_id, language=lang.value, code=editorial_code,
                                  template_type=template.value, driver_code=driver_code,
                                  stdins=tuple(inputs)).to_payload(),
            serial_key=f"{exam.room_id}|mentor", meta={"roomId": exam.room_id, "language": lang.value},
        ), wait_seconds=self._wait)

    def warmup(self, room_id: str, principal: Principal) -> dict[str, Any]:
        """Prepare this instance's runtimes for the paper's languages (waits up to the timeout)."""
        viewer = self._access.as_mentor_or_participant(room_id, principal)
        languages = list(viewer.exam.paper.languages)
        executor = self._executor()
        if executor is None or not languages:
            return {"languages": [lang.value for lang in languages], "ready": []}
        executor.prewarm(languages)
        ready = executor.wait_ready(languages, self._warmup_seconds)
        return {"languages": [lang.value for lang in languages], "ready": [lang.value for lang in ready]}


def _coding(question: Question) -> Question:
    if question.coding is None:
        raise ValidationFailed("Only coding questions can be run")
    return question


def _check_stdins(stdins: list[str]) -> None:
    if not stdins:
        raise ValidationFailed("Custom input is empty")
    if len(stdins) > MAX_STDINS:
        raise ValidationFailed(f"At most {MAX_STDINS} inputs per run")
    if any(len(s) > MAX_STDIN_CHARS for s in stdins):
        raise PayloadTooLarge("Custom input is larger than 64 KB")
