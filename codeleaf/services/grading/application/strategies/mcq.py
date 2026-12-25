"""Multiple-choice questions."""

from __future__ import annotations

from codeleaf.contracts.assessment import Answer, GradableQuestion, GradeResult, GradingOptions, McqKey, QuestionType
from codeleaf.services.grading.application.ports import DEFAULT_OPTIONS, Datasets
from codeleaf.services.grading.application.strategies import require_key
from codeleaf.services.grading.domain.scoring import score_mcq


class McqGrader:
    question_type = QuestionType.MCQ

    def grade(self, question: GradableQuestion, answer: Answer, *, datasets: Datasets | None = None,
              options: GradingOptions = DEFAULT_OPTIONS) -> GradeResult:
        key: McqKey = require_key(question, question.mcq, "multiple-choice")
        outcome = score_mcq(key, answer.selected_options, question.marks)
        return GradeResult(score=outcome.score, max_score=float(question.marks), verdict=outcome.verdict)
