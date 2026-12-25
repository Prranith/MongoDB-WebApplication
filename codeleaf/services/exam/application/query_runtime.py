"""What every query over an exam's datasets runs on: the loaded collections and the engines.

Each query language is an adapter over its optional engine (Adapter) and the
adapters are looked up by question type in :class:`QueryEngines` (Strategy +
Registry): a third language is a new adapter, not a new branch. Every run
returns one typed :class:`QueryOutcome`, so callers never read a transport dict.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol

from codeleaf.common.errors import ServiceUnavailable
from codeleaf.contracts.assessment import QuestionType
from codeleaf.contracts.query_engines import MongoQueryEngine, SqlQueryEngine
from codeleaf.services.exam.application.ports import DatasetRepository
from codeleaf.services.exam.domain.exam import Exam

Collections = Mapping[str, Sequence[Mapping[str, Any]]]


class DatasetLoader:
    """Builds the ``{collection: documents}`` mapping engines and the grader run over."""

    def __init__(self, datasets: DatasetRepository) -> None:
        self._datasets = datasets

    def collections(self, exam: Exam, dataset_ids: Sequence[str]) -> dict[str, list[dict[str, Any]]]:
        metas = [exam.dataset(d) for d in dataset_ids]
        loaded = {d.meta.id: d for d in self._datasets.many(exam.room_id, [m.id for m in metas])}
        return {meta.collection: [dict(doc) for doc in loaded[meta.id].documents] for meta in metas
                if meta.id in loaded}


@dataclass(frozen=True)
class QueryOutcome:
    """The result of one query: typed fields for the answer key, plus the JSON view the API returns."""

    count: int
    truncated: bool
    view: Mapping[str, Any]
    documents: tuple[Any, ...] = ()
    columns: tuple[str, ...] = ()
    rows: tuple[tuple[Any, ...], ...] = field(default=())

    def to_view(self) -> dict[str, Any]:
        """The HTTP body (same keys, same order, as the engine-specific shapes)."""
        return dict(self.view)


class QueryEngineAdapter(Protocol):
    """One query language over its (optional) engine."""

    @property
    def kind(self) -> QuestionType: ...

    def run(self, query: str, collections: Collections, *, limit: int) -> QueryOutcome:
        """Raise ``ServiceUnavailable`` when the engine is absent; ``QueryFailed`` propagates."""


class SqlQueryAdapter:
    """SQL questions on the lazily resolved :class:`SqlQueryEngine` (Adapter)."""

    kind = QuestionType.SQL_QUERY

    def __init__(self, engine: Callable[[], SqlQueryEngine | None]) -> None:
        self._engine = engine

    def run(self, query: str, collections: Collections, *, limit: int) -> QueryOutcome:
        engine = self._engine()
        if engine is None:
            raise ServiceUnavailable("SQL queries are not available right now")
        result = engine.run(query, collections, limit=limit)
        rows = [list(r) for r in result.rows]
        view = {"kind": self.kind.value, "columns": list(result.columns), "rows": rows,
                "operation": result.operation, "durationMs": result.duration_ms,
                "truncated": result.truncated, "count": len(result.rows)}
        return QueryOutcome(count=len(result.rows), truncated=result.truncated, view=view,
                            columns=tuple(result.columns), rows=tuple(tuple(r) for r in rows))


class MongoQueryAdapter:
    """MongoDB questions on the lazily resolved :class:`MongoQueryEngine` (Adapter)."""

    kind = QuestionType.MONGO_QUERY

    def __init__(self, engine: Callable[[], MongoQueryEngine | None]) -> None:
        self._engine = engine

    def run(self, query: str, collections: Collections, *, limit: int) -> QueryOutcome:
        engine = self._engine()
        if engine is None:
            raise ServiceUnavailable("MongoDB queries are not available right now")
        result = engine.run(query, collections, limit=limit)
        view = {"kind": self.kind.value, "documents": list(result.documents), "operation": result.operation,
                "collection": result.collection, "durationMs": result.duration_ms,
                "truncated": result.truncated, "count": len(result.documents)}
        return QueryOutcome(count=len(result.documents), truncated=result.truncated, view=view,
                            documents=tuple(result.documents))


class QueryEngines:
    """The query adapters keyed by question type (Registry of Strategies).

    A kind without its own adapter runs on ``default`` (MongoDB unless told
    otherwise), which is how every non-SQL query has always run.
    """

    def __init__(self, adapters: Iterable[QueryEngineAdapter], *, default: QuestionType = QuestionType.MONGO_QUERY
                 ) -> None:
        self._adapters: dict[QuestionType, QueryEngineAdapter] = {a.kind: a for a in adapters}
        if default not in self._adapters:
            raise ValueError(f"No query adapter registered for the default kind {default.value}")
        self._default = self._adapters[default]

    def run(self, kind: QuestionType, query: str, collections: Collections, *, limit: int) -> QueryOutcome:
        return self._adapters.get(kind, self._default).run(query, collections, limit=limit)
