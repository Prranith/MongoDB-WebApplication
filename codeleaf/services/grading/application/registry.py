"""Registries that map a key onto a strategy (open for extension, closed for edits)."""

from __future__ import annotations

from collections.abc import Iterable, Mapping

from codeleaf.common.errors import ValidationFailed
from codeleaf.contracts.assessment import QuestionType
from codeleaf.contracts.execution import Language
from codeleaf.services.grading.application.ports import DriverMerger, QuestionGrader


class QuestionGraderRegistry:
    def __init__(self, graders: Iterable[QuestionGrader] = ()) -> None:
        self._graders: dict[QuestionType, QuestionGrader] = {}
        for grader in graders:
            self.register(grader)

    def register(self, grader: QuestionGrader) -> None:
        if grader.question_type in self._graders:
            raise ValueError(f"A grader for {grader.question_type.value!r} is already registered")
        self._graders[grader.question_type] = grader

    def for_type(self, question_type: QuestionType) -> QuestionGrader:
        grader = self._graders.get(question_type)
        if grader is None:
            raise ValidationFailed(f"Questions of type {getattr(question_type, 'value', question_type)!r} "
                                   "cannot be graded")
        return grader

    def types(self) -> tuple[QuestionType, ...]:
        return tuple(self._graders)


class DriverMergerRegistry:
    """Per-language driver merging with a default for languages that need nothing special."""

    def __init__(self, default: DriverMerger, overrides: Mapping[Language, DriverMerger] | None = None) -> None:
        self._default = default
        self._mergers: dict[Language, DriverMerger] = dict(overrides or {})

    def register(self, language: Language, merger: DriverMerger) -> None:
        self._mergers[language] = merger

    def for_language(self, language: Language) -> DriverMerger:
        return self._mergers.get(language, self._default)
