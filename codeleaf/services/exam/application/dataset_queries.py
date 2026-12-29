"""Running a query over private copies of the exam's datasets (never a grade)."""

from __future__ import annotations

from typing import Any

from codeleaf.common import progress
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.security import Principal
from codeleaf.contracts.assessment import QuestionType
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.query_runtime import DatasetLoader, QueryEngines
from codeleaf.services.exam.domain.lifecycle import Operation

MAX_STUDENT_ROWS = 1000

_KIND_ALIASES = {"mongo": QuestionType.MONGO_QUERY, "mongodb": QuestionType.MONGO_QUERY,
                 "mongo_query": QuestionType.MONGO_QUERY, "sql": QuestionType.SQL_QUERY,
                 "sql_query": QuestionType.SQL_QUERY}


class DatasetQueries:
    """A student's (or the mentor's) query, in the question's language over its datasets."""

    def __init__(self, access: ExamAccess, loader: DatasetLoader, engines: QueryEngines) -> None:
        self._access = access
        self._loader = loader
        self._engines = engines

    def query(self, room_id: str, principal: Principal, *, query: str, kind: str | None = None,
              question_id: str | None = None, dataset_ids: list[str] | None = None,
              limit: int = 100) -> dict[str, Any]:
        """Run a student's (or the mentor's) query over private copies of the exam's datasets.

        With ``question_id`` the question decides the query language and the default datasets.
        """
        viewer = self._access.as_worker(room_id, principal, Operation.QUERY)
        ids = list(dataset_ids or [])
        query_kind = _query_kind(kind)
        if question_id:
            question = viewer.exam.paper.question(question_id)
            if not question.is_query:
                raise ValidationFailed("This question does not take a query")
            query_kind = question.type
            ids = ids or list(question.query.dataset_ids)
        if not ids:
            raise ValidationFailed("Choose at least one dataset")
        progress.report(0.03, "Loading the question's datasets", f"{len(ids)} dataset{'s' if len(ids) != 1 else ''}",
                        "prepare")
        collections = self._loader.collections(viewer.exam, ids)
        with progress.span(0.15, 1.0):
            return self._engines.run(query_kind, query, collections,
                                     limit=max(1, min(limit, MAX_STUDENT_ROWS))).to_view()


def _query_kind(raw: str | None) -> QuestionType:
    if not raw:
        return QuestionType.MONGO_QUERY
    kind = _KIND_ALIASES.get(raw.strip().lower())
    if kind is None:
        raise ValidationFailed("kind must be 'mongo_query' or 'sql_query'")
    return kind
