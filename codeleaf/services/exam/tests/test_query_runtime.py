"""Query adapters and their registry: typed outcomes, unchanged HTTP JSON, one 503 per missing engine."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import ServiceUnavailable, ValidationFailed
from codeleaf.contracts.assessment import QuestionType
from codeleaf.contracts.query_engines import MongoQueryResult, QueryFailed, SqlQueryResult
from codeleaf.services.exam.application.answer_keys import AnswerKeyFreezer
from codeleaf.services.exam.application.query_runtime import (
    MongoQueryAdapter,
    QueryEngines,
    QueryOutcome,
    SqlQueryAdapter,
)
from codeleaf.services.exam.domain.datasets import ANSWER_KEY_LIMIT
from codeleaf.services.exam.domain.paper import QueryPart, Question
from codeleaf.services.exam.tests.fakes import FakeMongoEngine, FakeSqlEngine

START = datetime(2026, 1, 1, tzinfo=UTC).timestamp()
ORDERS = {"orders": [{"id": 1, "total": 10}, {"id": 2, "total": 20}]}


def _legacy_sql_view(kind: QuestionType, result: SqlQueryResult) -> dict[str, Any]:
    """The dict ``QueryEngines.run`` returned before the adapters (the HTTP body)."""
    return {"kind": kind.value, "columns": list(result.columns), "rows": [list(r) for r in result.rows],
            "operation": result.operation, "durationMs": result.duration_ms,
            "truncated": result.truncated, "count": len(result.rows)}


def _legacy_mongo_view(kind: QuestionType, result: MongoQueryResult) -> dict[str, Any]:
    return {"kind": kind.value, "documents": list(result.documents), "operation": result.operation,
            "collection": result.collection, "durationMs": result.duration_ms, "truncated": result.truncated,
            "count": len(result.documents)}


def _engines(mongo: Any = None, sql: Any = None) -> QueryEngines:
    return QueryEngines([MongoQueryAdapter(lambda: mongo), SqlQueryAdapter(lambda: sql)])


def test_sql_view_is_byte_identical_to_the_old_body() -> None:
    sql = FakeSqlEngine()
    outcome = _engines(sql=sql).run(QuestionType.SQL_QUERY, "select * from orders", ORDERS, limit=10)
    legacy = _legacy_sql_view(QuestionType.SQL_QUERY, sql.run("select * from orders", ORDERS, limit=10))
    assert json.dumps(outcome.to_view()) == json.dumps(legacy)
    assert (outcome.count, outcome.truncated, outcome.columns, outcome.rows) == (2, False, ("id", "total"),
                                                                                  ((1, 10), (2, 20)))


def test_mongo_view_is_byte_identical_to_the_old_body() -> None:
    mongo = FakeMongoEngine()
    outcome = _engines(mongo=mongo).run(QuestionType.MONGO_QUERY, "db.orders.find({})", ORDERS, limit=1)
    legacy = _legacy_mongo_view(QuestionType.MONGO_QUERY, FakeMongoEngine().run("db.orders.find({})", ORDERS, limit=1))
    assert json.dumps(outcome.to_view()) == json.dumps(legacy)
    assert outcome.truncated and outcome.count == 1 and outcome.documents == ({"id": 1, "total": 10},)


def test_kinds_without_an_adapter_run_on_mongo_as_before() -> None:
    outcome = _engines(mongo=FakeMongoEngine()).run(QuestionType.CODING, "db.orders.find({})", ORDERS, limit=5)
    assert outcome.view["documents"] and outcome.count == 2


@pytest.mark.parametrize(("kind", "message"), [
    (QuestionType.SQL_QUERY, "SQL queries are not available right now"),
    (QuestionType.MONGO_QUERY, "MongoDB queries are not available right now"),
])
def test_a_missing_engine_is_a_503_with_the_same_message(kind: QuestionType, message: str) -> None:
    with pytest.raises(ServiceUnavailable) as caught:
        _engines().run(kind, "q", ORDERS, limit=5)
    assert caught.value.message == message


def test_query_failures_propagate() -> None:
    with pytest.raises(QueryFailed):
        _engines(sql=FakeSqlEngine()).run(QuestionType.SQL_QUERY, "select * from nowhere", ORDERS, limit=5)


def test_the_registry_needs_its_default_adapter() -> None:
    with pytest.raises(ValueError):
        QueryEngines([SqlQueryAdapter(lambda: None)])


class _Adapter:
    """A third query language: a new adapter, no edits to the registry."""

    def __init__(self, kind: QuestionType, outcome: QueryOutcome) -> None:
        self.kind = kind
        self._outcome = outcome

    def run(self, query: str, collections: Any, *, limit: int) -> QueryOutcome:
        assert limit == ANSWER_KEY_LIMIT
        return self._outcome


class _Loader:
    def collections(self, exam: Any, dataset_ids: Any) -> dict[str, list[dict[str, Any]]]:
        return {"orders": []}


def _freezer(outcome: QueryOutcome) -> AnswerKeyFreezer:
    engines = QueryEngines([_Adapter(QuestionType.MONGO_QUERY, outcome)])
    return AnswerKeyFreezer(keys=None, loader=_Loader(), engines=engines,   # type: ignore[arg-type]
                            clock=FrozenClock(START), retention=None)  # type: ignore[arg-type]


QUESTION = Question("q9", QuestionType.MONGO_QUERY, 5.0, text="Find", query=QueryPart(("d1",), "db.orders.find({})"))


def test_the_freezer_builds_the_key_from_typed_fields() -> None:
    outcome = QueryOutcome(count=2, truncated=False, view={}, documents=({"a": 1}, {"a": 2}))
    key = _freezer(outcome).compute(None, QUESTION)   # type: ignore[arg-type]
    assert (key.question_id, key.count, key.documents, key.columns, key.rows) == ("q9", 2, ({"a": 1}, {"a": 2}),
                                                                                  (), ())
    assert key.frozen_at == datetime(2026, 1, 1, tzinfo=UTC)


def test_a_truncated_expected_answer_is_still_refused() -> None:
    outcome = QueryOutcome(count=ANSWER_KEY_LIMIT, truncated=True, view={})
    with pytest.raises(ValidationFailed, match="narrow the query"):
        _freezer(outcome).compute(None, QUESTION)   # type: ignore[arg-type]
