"""The ``exam.run`` job handler: one strategy per operation.

The operations are the :class:`RunOp` values (``samples``, ``custom`` and
``expected``); a new kind of run is a new entry in the strategy table, not a
new branch (Strategy pattern). Each strategy receives the typed
:class:`RunJobPayload`.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from codeleaf.common import progress
from codeleaf.contracts.assessment import CodeTemplate, CodingKey, TemplateType
from codeleaf.contracts.execution import CaseResult, Language
from codeleaf.contracts.jobs import JobContext, JobRejected
from codeleaf.services.exam.application.grading_map import coding_key
from codeleaf.services.exam.application.payloads import RunJobPayload, RunOp
from codeleaf.services.exam.application.ports import ExamReader, SandboxRunner
from codeleaf.services.exam.domain.paper import Question


def case_dict(result: CaseResult) -> dict[str, Any]:
    return {"status": result.status.value, "stdout": result.stdout, "stderr": result.stderr,
            "exitCode": result.exit_code, "durationMs": result.duration_ms, "ok": result.ok}


class RunJobHandler:
    """Runs code through the grader's sandbox for a queued ``exam.run`` job."""

    def __init__(self, exams: ExamReader, grader: SandboxRunner) -> None:
        self._exams = exams
        self._grader = grader
        self._operations: dict[RunOp, Callable[[RunJobPayload], dict[str, Any]]] = {
            RunOp.SAMPLES: self._run_samples, RunOp.CUSTOM: self._run_custom, RunOp.EXPECTED: self._expected_outputs}

    def handle(self, job: JobContext) -> dict[str, Any]:
        try:
            operation = self._operations[RunOp(str(job.payload.get("op")))]
        except (ValueError, KeyError) as exc:
            raise JobRejected("UNKNOWN_RUN", "Unknown run kind", 400) from exc
        return operation(RunJobPayload.from_payload(job.payload))

    def _question(self, payload: RunJobPayload) -> Question:
        exam = self._exams.get(payload.room_id)
        question = exam.paper.find(payload.question_id) if exam else None
        if question is None or question.coding is None:
            raise JobRejected("QUESTION_NOT_FOUND", "Question not found", 404)
        return question

    def _run_samples(self, payload: RunJobPayload) -> dict[str, Any]:
        question = self._question(payload)
        language = Language(payload.language)
        samples = question.coding.samples
        results = self._grader.run_code(coding_key(question.coding), language, payload.code,
                                        [case.input for case in samples] or [""])
        if not samples:   # nothing to compare: just show what the program printed
            return {"mode": "samples", "passed": 0, "total": 0, "cases": [],
                    "plain": case_dict(results[0]) if results else None}
        cases = []
        for index, (case, result) in enumerate(zip(samples, results, strict=False)):
            passed = result.ok and self._grader.outputs_match(result.stdout, case.expected_output)
            cases.append({"index": index, "input": case.input, "expectedOutput": case.expected_output,
                          "passed": passed, **case_dict(result)})
        return {"mode": "samples", "passed": sum(1 for c in cases if c["passed"]), "total": len(cases),
                "cases": cases, "plain": None}

    def _run_custom(self, payload: RunJobPayload) -> dict[str, Any]:
        """Student code and the editorial solution on the same custom inputs."""
        question = self._question(payload)
        language = Language(payload.language)
        key = coding_key(question.coding)
        stdins = list(payload.stdins)
        editorial = question.coding.template(language).editorial_code
        has_reference = bool(editorial.strip())
        with progress.span(0.0, 0.5 if has_reference else 1.0, "Your code" if has_reference else ""):
            actual = self._grader.run_code(key, language, payload.code, stdins)
        expected = []
        if has_reference:
            with progress.span(0.5, 1.0, "Reference solution"):
                expected = self._grader.expected_outputs(key, language, editorial, stdins)
        results = []
        for index, mine in enumerate(actual):
            reference = expected[index] if index < len(expected) else None
            results.append({"index": index, "actual": case_dict(mine),
                            "expected": case_dict(reference) if reference else None,
                            "verdict": self._verdict(mine, reference)})
        return {"mode": "custom", "results": results}

    def _verdict(self, mine: CaseResult, reference: CaseResult | None) -> str:
        if not mine.ok:
            return "runtime_error"
        if reference is None:
            return "no_reference"
        if not reference.ok:
            return "reference_error"
        return "accepted" if self._grader.outputs_match(mine.stdout, reference.stdout) else "wrong_answer"

    def _expected_outputs(self, payload: RunJobPayload) -> dict[str, Any]:
        language = Language(payload.language)
        key = CodingKey(test_cases=(), allowed_languages=(language,),
                        template_type=TemplateType(payload.template_type),
                        templates={language: CodeTemplate(driver_code=payload.driver_code,
                                                          editorial_code=payload.code)})
        results = self._grader.expected_outputs(key, language, payload.code, list(payload.stdins))
        outputs = [{"index": i, **case_dict(r)} for i, r in enumerate(results)]
        return {"outputs": outputs, "allOk": all(o["ok"] for o in outputs)}
