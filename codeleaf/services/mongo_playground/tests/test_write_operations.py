"""Update/delete strategies call their own ``SandboxCollection`` method explicitly."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from codeleaf.services.mongo_playground.application.operations.base import CursorPlan, ExecutionContext
from codeleaf.services.mongo_playground.application.operations.writes import (
    DeleteMany,
    DeleteOne,
    UpdateMany,
    UpdateOne,
)


class RecordingCollection:
    name = "people"

    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple, dict]] = []

    def _record(self, method: str, *args: Any, **kwargs: Any) -> Any:
        self.calls.append((method, args, kwargs))
        return SimpleNamespace(matched_count=2, modified_count=1, upserted_id=None, deleted_count=3)

    def update_one(self, *args: Any, **kwargs: Any) -> Any:
        return self._record("update_one", *args, **kwargs)

    def update_many(self, *args: Any, **kwargs: Any) -> Any:
        return self._record("update_many", *args, **kwargs)

    def delete_one(self, *args: Any, **kwargs: Any) -> Any:
        return self._record("delete_one", *args, **kwargs)

    def delete_many(self, *args: Any, **kwargs: Any) -> Any:
        return self._record("delete_many", *args, **kwargs)


def context(collection: RecordingCollection) -> ExecutionContext:
    return ExecutionContext(query=SimpleNamespace(), collection=collection, limit=50)


@pytest.mark.parametrize("operation, method", [(UpdateOne(), "update_one"), (UpdateMany(), "update_many")])
def test_updates_call_their_port_method(operation, method: str) -> None:
    collection = RecordingCollection()
    args = {"filter": {"age": 1}, "update": {"$set": {"x": 1}}, "options": {"upsert": True, "arrayFilters": [{}]}}

    outcome = operation.execute(context(collection), args, CursorPlan())

    assert collection.calls == [(method, ({"age": 1}, {"$set": {"x": 1}}), {"upsert": True, "array_filters": [{}]})]
    assert outcome.operation == operation.name
    assert outcome.documents == [{"acknowledged": True, "matchedCount": 2, "modifiedCount": 1, "upsertedCount": 0,
                                  "upsertedId": None}]


@pytest.mark.parametrize("operation, method", [(DeleteOne(), "delete_one"), (DeleteMany(), "delete_many")])
def test_deletes_call_their_port_method(operation, method: str) -> None:
    collection = RecordingCollection()

    outcome = operation.execute(context(collection), {"filter": {"age": 1}}, CursorPlan())

    assert collection.calls == [(method, ({"age": 1},), {})]
    assert outcome.documents == [{"acknowledged": True, "deletedCount": 3}]
