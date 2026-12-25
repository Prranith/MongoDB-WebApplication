"""Coding questions: run every test case in one batch and judge each output."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from codeleaf.common import progress
from codeleaf.contracts.assessment import (
    Answer,
    CaseOutcome,
    CodingKey,
    GradableQuestion,
    GradeResult,
    GradingOptions,
    QuestionType,
    RevealedCase,
    TestCase,
    Verdict,
)
from codeleaf.contracts.execution import CaseResult
from codeleaf.services.grading.application.code_runner import CodeRunner, ensure_allowed
from codeleaf.services.grading.application.ports import DEFAULT_OPTIONS, Datasets
from codeleaf.services.grading.application.strategies import require_key
from codeleaf.services.grading.domain.disclosure import RevealPolicy, clip
from codeleaf.services.grading.domain.scoring import proportional
from codeleaf.services.grading.domain.verdicts import (
    SUBMISSION_LEVEL_VERDICTS,
    CaseVerdictPolicy,
    SubmissionVerdictPolicy,
)

_PROGRAM_ERRORS = (Verdict.RUNTIME_ERROR, Verdict.TIME_LIMIT_EXCEEDED)


@dataclass(frozen=True)
class _JudgedCase:
    index: int
    case: TestCase
    result: CaseResult
    verdict: Verdict

    @property
    def passed(self) -> bool:
        return self.verdict is Verdict.ACCEPTED


class CodingGrader:
    question_type = QuestionType.CODING

    def __init__(self, runner: CodeRunner, case_policy: CaseVerdictPolicy, submission_policy: SubmissionVerdictPolicy,
                 reveal_policy: RevealPolicy, *, detail_chars: int) -> None:
        self._runner = runner
        self._case_policy = case_policy
        self._submission_policy = submission_policy
        self._reveal = reveal_policy
        self._detail_chars = detail_chars

    def grade(self, question: GradableQuestion, answer: Answer, *, datasets: Datasets | None = None,
              options: GradingOptions = DEFAULT_OPTIONS) -> GradeResult:
        key: CodingKey = require_key(question, question.coding, "coding")
        language = ensure_allowed(key, answer.language)
        marks = float(question.marks)
        if not key.test_cases:
            # Nothing to judge against: the question awards its marks for any program.
            return GradeResult(score=marks, max_score=marks, verdict=Verdict.ACCEPTED)

        with progress.span(0.0, 0.96):
            results = self._runner.run(key, language, answer.code, [case.input for case in key.test_cases])
        progress.report(0.97, "Comparing output with the expected answers",
                        f"{len(key.test_cases)} test case{'s' if len(key.test_cases) != 1 else ''}", "grade")

        judged = [_JudgedCase(i, case, result, self._case_policy.classify(result, case.expected_output))
                  for i, (case, result) in enumerate(zip(key.test_cases, results, strict=False))]
        passed = sum(1 for item in judged if item.passed)
        verdict = self._submission_policy.combine([item.verdict for item in judged])
        return GradeResult(
            score=proportional(marks, passed, len(judged)),
            max_score=marks,
            verdict=verdict,
            passed=passed,
            total=len(judged),
            cases=tuple(self._outcome(item) for item in judged),
            error=self._error(judged, verdict),
            runtime_ms=max((item.result.duration_ms for item in judged), default=0),
            revealed=self._revealed(judged) if options.reveal_first_hidden_failure else None,
        )

    # Disclosure ------------------------------------------------------------
    def _outcome(self, item: _JudgedCase) -> CaseOutcome:
        hidden = not item.case.is_sample
        common = dict(index=item.index, passed=item.passed, hidden=hidden, verdict=item.verdict,
                      runtime_ms=item.result.duration_ms)
        if hidden:
            return CaseOutcome(**common)
        limit = self._detail_chars
        return CaseOutcome(**common, input=clip(item.case.input, limit),
                           expected_output=clip(item.case.expected_output, limit),
                           actual_output=clip(item.result.output, limit))

    def _error(self, judged: Sequence[_JudgedCase], verdict: Verdict) -> str:
        """The error worth showing once, without ever quoting hidden data.

        Compiler, sandbox and availability messages do not depend on the
        input, so they are shown. A runtime error is shown only when it came
        from a visible sample case.
        """
        if verdict in SUBMISSION_LEVEL_VERDICTS:
            source = next(item for item in judged if item.verdict is verdict)
        else:
            source = next((item for item in judged
                           if item.case.is_sample and item.verdict in _PROGRAM_ERRORS), None)
            if source is None:
                return ""
        return clip(source.result.stderr or source.result.stdout, self._detail_chars).strip()

    def _revealed(self, judged: Sequence[_JudgedCase]) -> RevealedCase | None:
        item = next((item for item in judged
                     if not item.case.is_sample and item.verdict is Verdict.WRONG_ANSWER), None)
        if item is None:
            return None
        return RevealedCase(
            index=item.index,
            input="",  # hidden inputs are never revealed
            expected_output=self._reveal.clip(item.case.expected_output),
            actual_output=self._reveal.shown_output(item.result.stdout, item.case.input),
        )
