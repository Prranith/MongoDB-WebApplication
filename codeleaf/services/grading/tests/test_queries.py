from __future__ import annotations

import pytest
from bson import ObjectId

from codeleaf.common.errors import ServiceUnavailable, ValidationFailed
from codeleaf.contracts.assessment import Answer, GradableQuestion, QueryKey, QuestionType, Verdict
from codeleaf.services.grading.module import build_grader
from codeleaf.services.grading.tests.fakes import FakeExecutor, FakeMongoEngine, FakeSqlEngine

DATASETS = {"orders": [{"_id": 1, "item": "pen", "qty": 2}, {"_id": 2, "item": "ink", "qty": 5}]}


def _mongo_question(expected, *, order_sensitive=False, names=("orders",), marks=5.0) -> GradableQuestion:
    return GradableQuestion(id="m1", type=QuestionType.MONGO_QUERY, marks=marks, query=QueryKey(
        dataset_names=names, expected_documents=tuple(expected), order_sensitive=order_sensitive))


def _sql_question(columns, rows, *, order_sensitive=False, names=("orders",)) -> GradableQuestion:
    return GradableQuestion(id="s1", type=QuestionType.SQL_QUERY, marks=4.0, query=QueryKey(
        dataset_names=names, expected_columns=tuple(columns), expected_rows=tuple(tuple(r) for r in rows),
        order_sensitive=order_sensitive))


def _mongo(engine, question, query="db.orders.find({})", datasets=DATASETS):
    return build_grader(FakeExecutor(), mongo_engine=lambda: engine).grade(
        question, Answer(query=query), datasets=datasets)


def _sql(engine, question, query="SELECT item, qty FROM orders", datasets=DATASETS):
    return build_grader(FakeExecutor(), sql_engine=lambda: engine).grade(
        question, Answer(query=query), datasets=datasets)


def test_mongo_full_marks_for_the_same_documents_in_any_order() -> None:
    engine = FakeMongoEngine([{"_id": str(ObjectId()), "item": "ink", "qty": 5.0}, {"item": "pen", "qty": 2}])
    result = _mongo(engine, _mongo_question([{"qty": 2, "item": "pen"}, {"item": "ink", "qty": 5}]))

    assert (result.score, result.max_score, result.verdict) == (5.0, 5.0, Verdict.ACCEPTED)
    assert engine.calls[0]["query"] == "db.orders.find({})"
    assert engine.calls[0]["limit"] == 3  # one more than expected is enough to spot extra documents


def test_mongo_order_sensitive_questions_need_the_order() -> None:
    engine = FakeMongoEngine([{"item": "ink"}, {"item": "pen"}])
    result = _mongo(engine, _mongo_question([{"item": "pen"}, {"item": "ink"}], order_sensitive=True))

    assert (result.score, result.verdict) == (0.0, Verdict.WRONG_ANSWER)


def test_mongo_extra_documents_are_wrong() -> None:
    engine = FakeMongoEngine([{"item": "pen"}, {"item": "ink"}])
    assert _mongo(engine, _mongo_question([{"item": "pen"}])).verdict is Verdict.WRONG_ANSWER


def test_mongo_dataset_names_become_collection_aliases() -> None:
    engine = FakeMongoEngine([])
    _mongo(engine, _mongo_question([], names=("shop_orders",)), datasets={"Orders": DATASETS["orders"]})

    collections = engine.calls[0]["collections"]
    assert collections["shop_orders"] is collections["Orders"] is collections["orders"]


def test_query_failure_is_a_wrong_answer_with_the_message() -> None:
    result = _mongo(FakeMongoEngine(error="Unknown operator $foo"), _mongo_question([{"item": "pen"}]))

    assert (result.score, result.verdict, result.error) == (0.0, Verdict.WRONG_ANSWER, "Unknown operator $foo")


def test_an_empty_query_is_wrong_without_running() -> None:
    engine = FakeMongoEngine([])
    result = _mongo(engine, _mongo_question([]), query="   ")

    assert result.verdict is Verdict.WRONG_ANSWER and engine.calls == []


def test_query_questions_need_datasets() -> None:
    with pytest.raises(ValidationFailed):
        _mongo(FakeMongoEngine([]), _mongo_question([]), datasets=None)


def test_missing_engines_make_grading_unavailable() -> None:
    grader = build_grader(FakeExecutor())

    with pytest.raises(ServiceUnavailable):
        grader.grade(_mongo_question([]), Answer(query="db.orders.find()"), datasets=DATASETS)
    with pytest.raises(ServiceUnavailable):
        grader.grade(_sql_question(["a"], []), Answer(query="SELECT 1"), datasets=DATASETS)


def test_sql_rows_compare_as_multisets_with_case_insensitive_columns() -> None:
    engine = FakeSqlEngine(["ITEM", "Qty"], [["ink", 5.0], ["pen", 2]])
    result = _sql(engine, _sql_question(["item", "qty"], [("pen", 2), ("ink", 5)]))

    assert (result.score, result.verdict) == (4.0, Verdict.ACCEPTED)
    assert engine.calls[0]["limit"] == 3


def test_sql_wrong_columns_rows_or_order() -> None:
    rows = [("pen", 2), ("ink", 5)]
    assert _sql(FakeSqlEngine(["item", "total"], [list(r) for r in rows]),
                _sql_question(["item", "qty"], rows)).score == 0.0
    assert _sql(FakeSqlEngine(["item", "qty"], [["pen", 2]]), _sql_question(["item", "qty"], rows)).score == 0.0
    assert _sql(FakeSqlEngine(["item", "qty"], [["ink", 5], ["pen", 2]]),
                _sql_question(["item", "qty"], rows, order_sensitive=True)).score == 0.0


def test_sql_aliases_and_failures() -> None:
    engine = FakeSqlEngine(["a"], [])
    _sql(engine, _sql_question(["a"], [], names=("sales",)), datasets={"Orders": []})
    assert engine.calls[0]["aliases"]["sales"] == "Orders"

    failed = _sql(FakeSqlEngine(error="no such table: x"), _sql_question(["a"], []))
    assert failed.verdict is Verdict.WRONG_ANSWER and failed.error == "no such table: x"
