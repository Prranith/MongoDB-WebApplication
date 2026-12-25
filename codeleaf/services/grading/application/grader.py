"""The :class:`~codeleaf.contracts.assessment.Grader` facade other services use."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from codeleaf.contracts.assessment import (
    Answer,
    CodingKey,
    GradableQuestion,
    GradeResult,
    GradingOptions,
)
from codeleaf.contracts.execution import CaseResult, Language
from codeleaf.services.grading.application.code_runner import CodeRunner, ensure_allowed
from codeleaf.services.grading.application.ports import DEFAULT_OPTIONS
from codeleaf.services.grading.application.registry import QuestionGraderRegistry
from codeleaf.services.grading.domain.comparison import OutputComparator


class GradingService:
    """Dispatches each question to its type's strategy; runs code for exam previews."""

    def __init__(self, graders: QuestionGraderRegistry, runner: CodeRunner, comparator: OutputComparator) -> None:
        self._graders = graders
        self._runner = runner
        self._comparator = comparator

    def grade(self, question: GradableQuestion, answer: Answer, *,
              datasets: Mapping[str, Sequence[Mapping[str, Any]]] | None = None,
              options: GradingOptions = DEFAULT_OPTIONS) -> GradeResult:
        return self._graders.for_type(question.type).grade(question, answer, datasets=datasets, options=options)

    def run_code(self, key: CodingKey, language: Language, code: str, stdins: Sequence[str]) -> list[CaseResult]:
        return self._runner.run(key, ensure_allowed(key, language), code, stdins)

    def outputs_match(self, actual: str, expected: str) -> bool:
        return self._comparator.matches(actual, expected)

    def expected_outputs(self, key: CodingKey, language: Language, editorial_code: str,
                         inputs: Sequence[str]) -> list[CaseResult]:
        """Run the reference solution (``editorial_code``, else the template's) on ``inputs``.

        Authoring tool for mentors, so ``allowed_languages`` is not enforced.
        """
        code = editorial_code
        if not code.strip():
            template = key.templates.get(language)
            code = template.editorial_code if template is not None else ""
        return self._runner.run(key, language, code, inputs)
