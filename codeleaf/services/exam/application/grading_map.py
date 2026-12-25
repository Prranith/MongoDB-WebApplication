"""Translates stored questions into the grading contract (one place)."""

from __future__ import annotations

from typing import Any

from codeleaf.contracts.assessment import (
    Answer,
    CodeTemplate,
    CodingKey,
    GradableQuestion,
    McqKey,
    QueryKey,
    QuestionType,
    TestCase,
)
from codeleaf.services.exam.application.ports import AnswerKeyRepository
from codeleaf.services.exam.application.query_runtime import DatasetLoader
from codeleaf.services.exam.domain.errors import AnswerKeyMissing
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.paper import CodingPart, Question
from codeleaf.services.exam.domain.submission import SubmittedAnswer, parse_language


def coding_key(part: CodingPart) -> CodingKey:
    return CodingKey(
        test_cases=tuple(TestCase(c.input, c.expected_output, c.is_sample) for c in part.test_cases),
        allowed_languages=part.allowed_languages, template_type=part.template_type,
        templates={lang: CodeTemplate(t.starter_code, t.driver_code, t.editorial_code)
                   for lang, t in part.templates.items()})


def contract_answer(answer: SubmittedAnswer) -> Answer:
    return Answer(selected_options=tuple(str(i) for i in answer.selected_options), code=answer.code,
                  language=parse_language(answer.language) if answer.language else None, query=answer.query)


class GradableQuestionMapper:
    """Builds the grader's view of a stored question (and the datasets a query question needs)."""

    def __init__(self, answer_keys: AnswerKeyRepository, loader: DatasetLoader) -> None:
        self._keys = answer_keys
        self._loader = loader

    def gradable(self, exam: Exam, question: Question) -> tuple[GradableQuestion, dict[str, list[Any]] | None]:
        """The question's key for the grader, plus the datasets a query question runs over."""
        if question.type is QuestionType.MCQ:
            mcq = question.mcq
            key = McqKey(frozenset(str(i) for i in mcq.correct), mcq.multi_select, mcq.partial_credit)
            return GradableQuestion(question.id, question.type, question.marks, mcq=key), None
        if question.type is QuestionType.CODING:
            return GradableQuestion(question.id, question.type, question.marks,
                                    coding=coding_key(question.coding)), None
        stored = self._keys.get(exam.room_id, question.id)
        if stored is None:
            raise AnswerKeyMissing()
        datasets = self._loader.collections(exam, question.query.dataset_ids)
        key = QueryKey(dataset_names=tuple(datasets), expected_documents=stored.documents,
                       expected_columns=stored.columns, expected_rows=stored.rows,
                       order_sensitive=question.query.order_sensitive)
        return GradableQuestion(question.id, question.type, question.marks, query=key), datasets
