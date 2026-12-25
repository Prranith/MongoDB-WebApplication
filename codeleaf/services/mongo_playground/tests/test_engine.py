"""MongoQueryEngine semantics that exams and grading rely on."""

from __future__ import annotations

import threading
import time
from datetime import UTC, datetime

import pytest
from bson import Decimal128, ObjectId

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import ServiceUnavailable
from codeleaf.app.testing import Harness
from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.contracts.query_engines import MongoQueryEngine, QueryFailed
from codeleaf.services.mongo_playground.application.engine import EngineLimits, MongoPlaygroundEngine
from codeleaf.services.mongo_playground.application.interpreter import QueryInterpreter
from codeleaf.services.mongo_playground.application.operations.cursor import CursorModifierRegistry
from codeleaf.services.mongo_playground.application.operations.registry import OperationRegistry
from codeleaf.services.mongo_playground.application.ports import ExecutionTimedOut
from codeleaf.services.mongo_playground.domain.constructors import ConstructorRegistry
from codeleaf.services.mongo_playground.domain.parser import QueryParser
from codeleaf.services.mongo_playground.domain.policies import ForbiddenOperatorPolicy, PolicyChain, RegexSafetyPolicy
from codeleaf.services.mongo_playground.infrastructure.executor import ThreadedQueryExecutor
from codeleaf.services.mongo_playground.infrastructure.mongomock_extensions import install_mongomock_extensions
from codeleaf.services.mongo_playground.infrastructure.sandbox import MongomockSandboxFactory

PEOPLE = [
    {"_id": 1, "name": "Ada", "age": 36, "tags": ["math", "code"], "joined": datetime(2024, 1, 2, tzinfo=UTC)},
    {"_id": 2, "name": "Grace", "age": 45, "tags": ["navy"], "joined": datetime(2023, 5, 6, tzinfo=UTC)},
    {"_id": 3, "name": "Alan", "age": 41, "tags": [], "joined": datetime(2022, 7, 8, tzinfo=UTC)},
]


class _EmptyCatalog:
    def list(self):
        return []

    def documents(self, name):
        raise AssertionError("engine must not read the catalog")


@pytest.fixture(scope="module")
def engine() -> MongoQueryEngine:
    harness = Harness(services=["mongo_playground"], fakes={DatasetCatalog: _EmptyCatalog()})
    return harness.container.resolve(MongoQueryEngine)


def run(engine: MongoQueryEngine, query: str, collections=None, limit: int = 100):
    return engine.run(query, {"people": PEOPLE} if collections is None else collections, limit=limit)


def test_find_with_modifiers(engine: MongoQueryEngine) -> None:
    result = run(engine, "db.people.find({ age: { $gt: 30 } }, { name: 1, _id: 0 }).sort({ age: -1 }).skip(1).limit(1)")
    assert result.documents == [{"name": "Alan"}]
    assert (result.operation, result.collection, result.truncated) == ("find", "people", False)


def test_find_options_object_is_honoured(engine: MongoQueryEngine) -> None:
    result = run(engine, "db.people.find({}, {}, { sort: { age: 1 }, limit: 2, projection: { name: 1 } })")
    assert [d["name"] for d in result.documents] == ["Ada", "Alan"]


def test_results_are_json_safe(engine: MongoQueryEngine) -> None:
    oid = ObjectId("603f7e2b9b1d8c2b4c8b0001")
    docs = [{"_id": oid, "at": datetime(2024, 1, 31, 9, tzinfo=UTC), "price": Decimal128("9.99"),
             "ratio": float("nan")}]
    (doc,) = run(engine, "db.items.find()", {"items": docs}).documents
    assert doc == {"_id": str(oid), "at": "2024-01-31T09:00:00.000Z", "price": "9.99", "ratio": "NaN"}


def test_limit_truncates_and_is_bounded(engine: MongoQueryEngine) -> None:
    result = run(engine, "db.people.find()", limit=2)
    assert len(result.documents) == 2 and result.truncated is True
    assert run(engine, "db.people.find()", limit=3).truncated is False
    assert len(run(engine, "db.people.find()", limit=0).documents) == 1  # clamped to 1


def test_engine_never_mutates_or_shares_caller_data(engine: MongoQueryEngine) -> None:
    data = {"people": [dict(p) for p in PEOPLE]}
    deleted = run(engine, "db.people.deleteMany({})", data)
    assert deleted.documents == [{"acknowledged": True, "deletedCount": 3}]
    assert len(data["people"]) == 3 and "_id" in data["people"][0]
    assert run(engine, "db.people.countDocuments({})", data).documents == [3]

    inserted = run(engine, "db.fresh.insertOne({ a: 1 })", {})
    assert inserted.documents[0]["acknowledged"] is True
    assert run(engine, "db.fresh.find()", {}).documents == []


def test_counts_and_distinct(engine: MongoQueryEngine) -> None:
    assert run(engine, "db.people.countDocuments({ age: { $gte: 41 } })").documents == [2]
    assert run(engine, "db.people.count()").documents == [3]
    assert run(engine, "db.people.estimatedDocumentCount()").documents == [3]
    counted = run(engine, "db.people.find({ age: { $gte: 41 } }).count()")
    assert (counted.operation, counted.documents) == ("count", [2])
    assert sorted(run(engine, "db.people.distinct('tags')").documents) == ["code", "math", "navy"]


def test_find_one_and_dates_and_regex(engine: MongoQueryEngine) -> None:
    assert run(engine, "db.people.findOne({ name: /^gr/i }, { _id: 0, name: 1 })").documents == [{"name": "Grace"}]
    assert run(engine, "db.people.findOne({ name: 'Nobody' })").documents == []
    recent = run(engine, "db.people.find({ joined: { $gte: ISODate('2023-01-01') } }, { _id: 1 })")
    assert [d["_id"] for d in recent.documents] == [1, 2]


def test_aggregate_with_round_and_reduce_extensions(engine: MongoQueryEngine) -> None:
    result = run(engine, """db.people.aggregate([
        { $group: { _id: null, avg: { $avg: "$age" } } },
        { $project: { _id: 0, avg: { $round: ["$avg", 1] } } } ])""")
    assert result.documents == [{"avg": 40.7}]
    reduced = run(engine, """db.people.aggregate([{ $match: { _id: 1 } },
        { $project: { _id: 0, joined: { $reduce: {
            input: "$tags", initialValue: "", in: { $concat: ["$$value", "$$this"] } } } } }])""")
    assert reduced.documents == [{"joined": "mathcode"}]


def test_lookup_across_supplied_collections(engine: MongoQueryEngine) -> None:
    orders = [{"_id": 10, "person": 1}, {"_id": 11, "person": 2}]
    result = run(engine, """db.orders.aggregate([
        { $lookup: { from: "people", localField: "person", foreignField: "_id", as: "who" } },
        { $project: { name: { $arrayElemAt: ["$who.name", 0] } } } ])""", {"orders": orders, "people": PEOPLE})
    assert result.documents == [{"_id": 10, "name": "Ada"}, {"_id": 11, "name": "Grace"}]


def test_write_operations_report_summaries(engine: MongoQueryEngine) -> None:
    assert run(engine, "db.people.updateMany({ age: { $gt: 40 } }, { $inc: { age: 1 } })").documents == [
        {"acknowledged": True, "matchedCount": 2, "modifiedCount": 2, "upsertedCount": 0, "upsertedId": None}]
    upserted = run(engine, "db.people.updateOne({ _id: 9 }, { $set: { name: 'New' } }, { upsert: true })").documents[0]
    assert upserted["upsertedId"] == 9 and upserted["upsertedCount"] == 1
    assert run(engine, "db.people.replaceOne({ _id: 1 }, { name: 'Ada L.' })").documents[0]["modifiedCount"] == 1
    many = run(engine, "db.people.insertMany([{ _id: 7 }, { _id: 8 }])").documents[0]
    assert many == {"acknowledged": True, "insertedCount": 2, "insertedIds": [7, 8]}
    assert run(engine, "db.people.deleteOne({ _id: 1 })").documents == [{"acknowledged": True, "deletedCount": 1}]
    assert run(engine, "db.people.drop()").documents == [{"acknowledged": True, "dropped": "people"}]


def test_find_one_and_modify_family(engine: MongoQueryEngine) -> None:
    after = run(engine, "db.people.findOneAndUpdate({ _id: 1 }, { $set: { age: 37 } }, "
                        "{ returnDocument: 'after', projection: { age: 1 } })")
    assert after.documents == [{"_id": 1, "age": 37}]
    before = run(engine, "db.people.findOneAndUpdate({ _id: 1 }, { $set: { age: 37 } }, { projection: { age: 1 } })")
    assert before.documents == [{"_id": 1, "age": 36}]
    replaced = run(engine, "db.people.findOneAndReplace({ _id: 2 }, { name: 'G' }, { returnNewDocument: true })")
    assert replaced.documents == [{"_id": 2, "name": "G"}]
    deleted = run(engine, "db.people.findOneAndDelete({}, { sort: { age: -1 }, projection: { name: 1 } })")
    assert deleted.documents == [{"_id": 2, "name": "Grace"}]


@pytest.mark.parametrize("query, message", [
    ("db.people.update({}, {})", "did you mean updateOne()?"),
    ("db.people.updateOne({}, { age: 1 })", "needs update operators"),
    ("db.people.replaceOne({}, { $set: { a: 1 } })", "needs a plain document"),
    ("db.people.deleteMany()", "needs filter"),
    ("db.people.find('x')", "expects filter to be an object"),
    ("db.people.find({}, {}, { bogus: 1 })", "Unknown option 'bogus'"),
    ("db.people.aggregate([{ $match: {}, $sort: {} }])", "exactly one $stage"),
    ("db.people.find().sort({ age: 2 })", "must be 1 or -1"),
    ("db.people.find().limit('5')", "whole number"),
    ("db.people.find().forEach(printjson)", "Unknown identifier"),
    ("db.people.find().map()", "needs a JavaScript function"),
    ("db.people.countDocuments().limit(1)", "does not return a cursor"),
    ("db.people.aggregate([]).sort({ a: 1 })", "is not supported after aggregate()"),
    ("db.people.find().count().limit(1)", "count() must be the last call"),
    ("db.people.find({ $where: 'this.age > 1' })", "$where is not allowed"),
    ("db.people.insertOne({ _id: 1 })", "Duplicate"),
    ("db.people.aggregate([{ $bogus: 1 }])", "bogus"),
])
def test_invalid_queries_fail_with_helpful_messages(engine: MongoQueryEngine, query: str, message: str) -> None:
    with pytest.raises(QueryFailed) as caught:
        run(engine, query)
    assert message.lower() in caught.value.message.lower()
    assert caught.value.status == 400 and "line" in caught.value.details


def test_overlong_queries_are_rejected(engine: MongoQueryEngine) -> None:
    with pytest.raises(QueryFailed, match="too long"):
        run(engine, "db.people.find({ a: '" + "x" * 100_001 + "' })")


def test_translated_shows_the_canonical_query(engine: MongoQueryEngine) -> None:
    result = run(engine, "db['people'].find({'age':{$gt:40}}).limit(1);")
    assert result.translated == "db.people.find({ age: { $gt: 40 } }).limit(1)"


class _SlowSandboxes:
    def create(self, collections):
        time.sleep(0.5)
        return MongomockSandboxFactory().create(collections)


def _engine_with(sandboxes, *, timeout: float, executor=None) -> MongoPlaygroundEngine:
    return MongoPlaygroundEngine(
        parser=QueryParser(ConstructorRegistry.default(), now=lambda: datetime.now(UTC)),
        policies=PolicyChain([ForbiddenOperatorPolicy(), RegexSafetyPolicy()]),
        interpreter=QueryInterpreter(OperationRegistry.default(), CursorModifierRegistry.default()),
        sandboxes=sandboxes, executor=executor or ThreadedQueryExecutor(2, 1.0), clock=FrozenClock(),
        limits=EngineLimits(timeout_seconds=timeout))


def test_queries_over_their_time_budget_fail() -> None:
    engine = _engine_with(_SlowSandboxes(), timeout=0.05)
    with pytest.raises(QueryFailed) as caught:
        engine.run("db.people.find()", {"people": PEOPLE})
    assert "took too long" in caught.value.message
    assert caught.value.details == {"reason": "timeout"}


def test_executor_refuses_work_when_all_slots_stay_busy() -> None:
    executor = ThreadedQueryExecutor(concurrency=1, queue_timeout=0.05)
    release = threading.Event()
    started = threading.Event()

    def blocking():
        started.set()
        release.wait(5)
        return "done"

    holder = threading.Thread(target=lambda: executor.submit(blocking, timeout=5))
    holder.start()
    started.wait(5)
    try:
        with pytest.raises(ServiceUnavailable):
            executor.submit(lambda: "second", timeout=1)
    finally:
        release.set()
        holder.join(5)
    assert executor.submit(lambda: "third", timeout=1) == "third"


def test_overrunning_work_keeps_its_slot_until_it_finishes() -> None:
    executor = ThreadedQueryExecutor(concurrency=1, queue_timeout=0.05)
    with pytest.raises(ExecutionTimedOut):
        executor.submit(lambda: time.sleep(0.3), timeout=0.01)
    with pytest.raises(ServiceUnavailable):
        executor.submit(lambda: None, timeout=1)
    time.sleep(0.4)
    assert executor.submit(lambda: 5, timeout=1) == 5


def test_executor_reraises_work_errors() -> None:
    with pytest.raises(ZeroDivisionError):
        ThreadedQueryExecutor(1, 1).submit(lambda: 1 / 0, timeout=1)


def test_mongomock_extensions_install_idempotently() -> None:
    install_mongomock_extensions()
    assert install_mongomock_extensions() is False
