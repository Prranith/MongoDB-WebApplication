from __future__ import annotations

from datetime import UTC, datetime

import pytest
from bson import ObjectId

from codeleaf.services.grading.domain.comparison import WhitespaceTolerantComparator
from codeleaf.services.grading.domain.datasets import collection_aliases
from codeleaf.services.grading.domain.disclosure import echoes_input
from codeleaf.services.grading.domain.values import same_columns, same_documents, same_rows
from codeleaf.services.grading.module import build_grader
from codeleaf.services.grading.tests.fakes import FakeExecutor


@pytest.mark.parametrize("actual, expected", [
    ("1 \n\n2\n", "1\n2"),
    ("1\r\n2\r\n", "1\n2"),
    ("\n\n  3  \n", "3"),
    ("a\t\n\n\nb", "a\nb"),
])
def test_outputs_match_ignores_newline_style_trailing_spaces_and_blank_lines(actual, expected) -> None:
    assert WhitespaceTolerantComparator().matches(actual, expected)
    assert build_grader(FakeExecutor()).outputs_match(actual, expected)


@pytest.mark.parametrize("actual, expected", [("1 2", "1  2"), ("12", "1\n2"), ("3", "4"), ("a\n  b", "a\nb")])
def test_outputs_match_keeps_meaningful_differences(actual, expected) -> None:
    assert not WhitespaceTolerantComparator().matches(actual, expected)


def test_documents_compare_order_insensitively_with_normalised_numbers() -> None:
    actual = [{"name": "Alice", "age": 25.0}, {"name": "Bob", "age": 30}]
    expected = [{"age": 30.0, "name": "Bob"}, {"name": "Alice", "age": 25}]

    assert same_documents(actual, expected, order_sensitive=False)
    assert not same_documents(actual, expected, order_sensitive=True)


def test_documents_normalise_bson_forms() -> None:
    oid = ObjectId()
    when = datetime(2024, 5, 1, 12, 30, tzinfo=UTC)
    actual = [{"ref": oid, "at": when, "n": {"$numberLong": "7"}, "nested": {"b": [1.0, 2.5], "a": True}}]
    expected = [{"ref": str(oid), "at": "2024-05-01T12:30:00Z", "n": 7, "nested": {"a": True, "b": [1, 2.5]}}]

    assert same_documents(actual, expected, order_sensitive=True)
    assert same_documents([{"ref": {"$oid": str(oid)}, "at": {"$date": "2024-05-01T12:30:00.000Z"}}],
                          [{"ref": oid, "at": datetime(2024, 5, 1, 12, 30)}], order_sensitive=True)


def test_generated_ids_are_ignored_but_group_keys_count() -> None:
    assert same_documents([{"_id": ObjectId(), "x": 1}], [{"_id": str(ObjectId()), "x": 1}], order_sensitive=True)
    assert not same_documents([{"_id": "Paris", "total": 3}], [{"_id": "Rome", "total": 3}], order_sensitive=True)


def test_booleans_differ_from_numbers_and_counts_must_match() -> None:
    assert not same_documents([{"v": True}], [{"v": 1}], order_sensitive=False)
    assert not same_documents([{"v": 1}, {"v": 1}], [{"v": 1}], order_sensitive=False)
    assert not same_documents([{"v": 1}, {"v": 1}, {"v": 2}], [{"v": 1}, {"v": 2}, {"v": 2}], order_sensitive=False)


def test_sql_rows_are_multisets_and_columns_case_insensitive() -> None:
    assert same_columns(["Name", "TOTAL"], ["name", "total"])
    assert not same_columns(["total", "name"], ["name", "total"])
    assert same_rows([["b", 2.0], ["a", 1]], [("a", 1), ("b", 2)], order_sensitive=False)
    assert not same_rows([["b", 2], ["a", 1]], [("a", 1), ("b", 2)], order_sensitive=True)
    assert not same_rows([["a", 1], ["a", 1]], [("a", 1), ("b", 2)], order_sensitive=False)


def test_echo_detection() -> None:
    assert echoes_input("you said SECRET\n", "SECRET")
    assert echoes_input("line two", "line one\nline two")
    assert not echoes_input("something else", "SECRET")
    assert not echoes_input("anything", "   ")


def test_collection_aliases() -> None:
    aliases = collection_aliases(["Orders", "ds_2"], ["orders_named", "customers"])

    assert aliases["orders_named"] == "Orders" and aliases["customers"] == "ds_2"
    assert aliases["orders"] == "Orders"
    assert "Orders" not in aliases  # keys are never shadowed
