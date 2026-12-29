"""Answers, graded attempts and the one rule that turns them into a score."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from codeleaf.common.errors import PayloadTooLarge, ValidationFailed
from codeleaf.contracts.assessment import QuestionType
from codeleaf.contracts.execution import Language
from codeleaf.services.exam.domain.paper import MAX_CODE_CHARS, Question
from codeleaf.services.exam.domain.participant import Standing

MAX_HIDDEN_REVEALS = 3
MAX_QUERY_CHARS = 20_000


@dataclass(frozen=True)
class SubmittedAnswer:
    selected_options: tuple[int, ...] = ()
    code: str = ""
    language: str = ""
    query: str = ""

    def checked_for(self, question: Question) -> SubmittedAnswer:
        """Keep only what the question's own type uses, validated."""
        if question.type is QuestionType.MCQ:
            options = question.mcq.options if question.mcq else ()
            if any(not 0 <= index < len(options) for index in self.selected_options):
                raise ValidationFailed("Unknown option selected")
            return SubmittedAnswer(selected_options=tuple(dict.fromkeys(self.selected_options)))
        if question.type is QuestionType.CODING:
            if len(self.code) > MAX_CODE_CHARS:
                raise PayloadTooLarge("Code must be smaller than 100 KB")
            language = parse_language(self.language)
            if question.coding is None:
                raise ValidationFailed(f"{language.value} is not allowed for this question")
            question.coding.require_language(language)
            return SubmittedAnswer(code=self.code, language=language.value)
        if len(self.query) > MAX_QUERY_CHARS:
            raise PayloadTooLarge("Query must be smaller than 20 KB")
        return SubmittedAnswer(query=self.query)


def parse_language(raw: str) -> Language:
    try:
        return Language.parse(raw)
    except ValueError as exc:
        raise ValidationFailed(str(exc)) from exc


@dataclass(frozen=True)
class GradedAttempt:
    score: float
    max_score: float
    verdict: str
    correct: bool
    passed: int = 0
    total: int = 0
    error: str = ""
    runtime_ms: int = 0


@dataclass(frozen=True)
class SubmissionRecord:
    """The latest state of one student's answer to one question.

    ``answer`` is the latest saved answer (draft or graded); ``graded`` is the
    latest graded attempt, which an autosave never changes.
    """

    room_id: str
    student_id: str
    question_id: str
    question_type: str
    answer: SubmittedAnswer
    graded: GradedAttempt | None = None
    submitted_at: datetime | None = None
    draft_saved_at: datetime | None = None

    @property
    def has_ungraded_draft(self) -> bool:
        """The answer was saved after the last grading (or was never graded)."""
        return self.draft_saved_at is not None and (self.graded is None or self.submitted_at is None
                                                    or self.draft_saved_at > self.submitted_at)


class ScorePolicy:
    @staticmethod
    def standing(records: list[SubmissionRecord]) -> Standing:
        graded = [r for r in records if r.graded is not None]
        times = [r.submitted_at for r in graded if r.submitted_at is not None]
        return Standing(
            score=round(sum(r.graded.score for r in graded), 4),
            answered=len(graded),
            correct=sum(1 for r in graded if r.graded.correct),
            last_submission_at=max(times) if times else None,
        )
