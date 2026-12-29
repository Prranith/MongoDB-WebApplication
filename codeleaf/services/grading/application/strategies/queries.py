"""Mongo and SQL query questions: run the student's query, compare with the frozen result.

Both engines are optional collaborators, resolved per call: grading a query
question while its engine's service is disabled raises ``ServiceUnavailable``.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Callable
from typing import Generic, TypeVar

from codeleaf.common import progress
from codeleaf.common.errors import ServiceUnavailable, ValidationFailed
from codeleaf.contracts.assessment import (
    Answer,
    GradableQuestion,
    GradeResult,
    GradingOptions,
    QueryKey,
    QuestionType,
    Verdict,
)
from codeleaf.contracts.query_engines import MongoQueryEngine, QueryFailed, SqlQueryEngine
from codeleaf.services.grading.application.ports import DEFAULT_OPTIONS, Datasets
from codeleaf.services.grading.application.strategies import require_key
from codeleaf.services.grading.domain.datasets import collection_aliases, with_aliases
from codeleaf.services.grading.domain.disclosure import clip
from codeleaf.services.grading.domain.scoring import all_or_nothing
from codeleaf.services.grading.domain.values import same_columns, same_documents, same_rows

E = TypeVar("E")

NO_QUERY = "No query was submitted."


def _report_comparison() -> None:
    progress.report(1.0, "Comparing the result with the expected answer", "", "grade")


class _QueryGrader(ABC, Generic[E]):
    """Template method: validate → resolve engine → run → compare → score."""

    question_type: QuestionType
    engine_label: str

    def __init__(self, engine: Callable[[], E | None], *, error_chars: int) -> None:
        self._engine = engine
        self._error_chars = error_chars

    def grade(self, question: GradableQuestion, answer: Answer, *, datasets: Datasets | None = None,
              options: GradingOptions = DEFAULT_OPTIONS) -> GradeResult:
        key: QueryKey = require_key(question, question.query, "query")
        if not datasets:
            raise ValidationFailed(f"Question {question.id!r} has no datasets to run the query on")
        engine = self._engine()
        if engine is None:
            raise ServiceUnavailable(f"{self.engine_label} questions cannot be graded right now")
        marks = float(question.marks)
        query = (answer.query or "").strip()
        if not query:
            return GradeResult(score=0.0, max_score=marks, verdict=Verdict.WRONG_ANSWER, error=NO_QUERY)
        try:
            with progress.span(0.0, 0.9, details=False):   # row counts would hint at the expected answer
                correct, runtime_ms = self._run_and_compare(engine, query, key, datasets)
        except QueryFailed as exc:
            return GradeResult(score=0.0, max_score=marks, verdict=Verdict.WRONG_ANSWER,
                               error=clip(exc.message, self._error_chars))
        return GradeResult(score=all_or_nothing(marks, correct), max_score=marks,
                           verdict=Verdict.ACCEPTED if correct else Verdict.WRONG_ANSWER,
                           passed=int(correct), total=1, runtime_ms=runtime_ms)

    @abstractmethod
    def _run_and_compare(self, engine: E, query: str, key: QueryKey, datasets: Datasets) -> tuple[bool, int]:
        """(matches the key, duration in ms)."""


class MongoQueryGrader(_QueryGrader[MongoQueryEngine]):
    question_type = QuestionType.MONGO_QUERY
    engine_label = "MongoDB query"

    def _run_and_compare(self, engine: MongoQueryEngine, query: str, key: QueryKey,
                         datasets: Datasets) -> tuple[bool, int]:
        # One row more than expected is enough to tell "too many" from "equal".
        result = engine.run(query, with_aliases(datasets, key.dataset_names), limit=len(key.expected_documents) + 1)
        _report_comparison()
        correct = same_documents(result.documents, key.expected_documents, order_sensitive=key.order_sensitive)
        return correct, int(result.duration_ms)


class SqlQueryGrader(_QueryGrader[SqlQueryEngine]):
    question_type = QuestionType.SQL_QUERY
    engine_label = "SQL query"

    def _run_and_compare(self, engine: SqlQueryEngine, query: str, key: QueryKey,
                         datasets: Datasets) -> tuple[bool, int]:
        aliases = collection_aliases(list(datasets), key.dataset_names)
        result = engine.run(query, datasets, limit=len(key.expected_rows) + 1, aliases=aliases)
        _report_comparison()
        correct = (same_columns(result.columns, key.expected_columns)
                   and same_rows(result.rows, key.expected_rows, order_sensitive=key.order_sensitive))
        return correct, int(result.duration_ms)
