"""One :class:`QuestionGrader` strategy per question type."""

from __future__ import annotations

from codeleaf.common.errors import ValidationFailed
from codeleaf.contracts.assessment import GradableQuestion


def require_key(question: GradableQuestion, key: object, kind: str):
    """The question's answer key for ``kind``, or a clear error when the paper is incomplete."""
    if key is None:
        raise ValidationFailed(f"Question {question.id!r} has no {kind} answer key")
    if question.marks < 0:
        raise ValidationFailed(f"Question {question.id!r} has negative marks")
    return key
