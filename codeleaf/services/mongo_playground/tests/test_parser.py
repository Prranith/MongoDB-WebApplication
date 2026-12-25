"""The mongo-shell grammar: what parses, what it becomes, and how errors point at the problem."""

from __future__ import annotations

import math
from datetime import UTC, datetime

import pytest
from bson import Decimal128, ObjectId
from bson.int64 import Int64
from bson.regex import Regex

from codeleaf.contracts.query_engines import QueryFailed
from codeleaf.services.mongo_playground.domain.constructors import ConstructorRegistry
from codeleaf.services.mongo_playground.domain.formatter import CanonicalFormatter
from codeleaf.services.mongo_playground.domain.parser import QueryParser
from codeleaf.services.mongo_playground.domain.policies import ForbiddenOperatorPolicy, RegexSafetyPolicy

NOW = datetime(2026, 1, 31, 9, 0, 0, 123456, tzinfo=UTC)


@pytest.fixture
def parser() -> QueryParser:
    return QueryParser(ConstructorRegistry.default(), now=lambda: NOW)


def args_of(parser: QueryParser, query: str):
    return parser.parse(query).method.args


@pytest.mark.parametrize("query, collection", [
    ("db.orders.find()", "orders"),
    ("db['order-items'].find()", "order-items"),
    ('db["orders"].find()', "orders"),
    ('db.getCollection("orders").find()', "orders"),
    ("orders.find()", "orders"),
    ("db.sales.archive.find()", "sales.archive"),
    ("  db . orders . find ( )  ;  ", "orders"),
])
def test_collection_target_forms(parser: QueryParser, query: str, collection: str) -> None:
    parsed = parser.parse(query)
    assert parsed.collection == collection
    assert parsed.method.name == "find"


def test_object_literals_with_all_key_styles_and_trailing_commas(parser: QueryParser) -> None:
    (doc,) = args_of(parser, """db.c.find({ plain: 1, "double": 2, 'single': 3, $and: [], 10: 'n', "a.b": 4, })""")
    assert doc == {"plain": 1, "double": 2, "single": 3, "$and": [], "10": "n", "a.b": 4}
    assert list(doc) == ["plain", "double", "single", "$and", "10", "a.b"]


def test_scalars_numbers_and_keywords(parser: QueryParser) -> None:
    (values,) = args_of(parser, "db.c.find([1, -2, 3.5, -4e2, 1E-3, .5, 0x1F, +7, true, false, null, undefined, "
                                "Infinity, -Infinity, NaN])")
    assert values[:13] == [1, -2, 3.5, -400.0, 0.001, 0.5, 31, 7, True, False, None, None, math.inf]
    assert values[13] == -math.inf and math.isnan(values[14])
    assert isinstance(values[0], int) and isinstance(values[2], float)


def test_string_escapes(parser: QueryParser) -> None:
    query = r"""db.c.find(["it\'s", "say \"hi\"", "tab\tnew\nline", "\u00e9\x41\u{1F600}", `raw`])"""
    (values,) = args_of(parser, query)
    assert values == ["it's", 'say "hi"', "tab\tnew\nline", "\u00e9A\U0001F600", "raw"]


def test_comments_are_ignored(parser: QueryParser) -> None:
    query = """// find paid orders
    db.orders /* the collection */ .find({ status: "PAID" // inline
    })"""
    assert args_of(parser, query) == ({"status": "PAID"},)


def test_regex_literals_keep_pattern_and_flags(parser: QueryParser) -> None:
    (doc,) = args_of(parser, r"db.c.find({ name: /^a[/x]\/b/im })")
    assert isinstance(doc["name"], Regex)
    assert doc["name"].pattern == r"^a[/x]\/b"
    assert doc["name"].flags  # i and m


def test_bson_constructors(parser: QueryParser) -> None:
    (doc,) = args_of(parser, """db.c.find({
        a: new Date("2024-01-31"), b: ISODate("2024-01-31T10:20:30.456Z"), c: Date(0), d: new Date(2024, 0, 31),
        e: new Date(), f: ObjectId("603f7e2b9b1d8c2b4c8b0001"), g: NumberInt("42"), h: NumberLong(9007199254740993),
        i: NumberDecimal("1.10"), j: new ISODate("2024-01-31T10:00:00+05:30") })""")
    assert doc["a"] == datetime(2024, 1, 31, tzinfo=UTC)
    assert doc["b"] == datetime(2024, 1, 31, 10, 20, 30, 456000, tzinfo=UTC)
    assert doc["c"] == datetime(1970, 1, 1, tzinfo=UTC)
    assert doc["d"] == datetime(2024, 1, 31, tzinfo=UTC)
    assert doc["e"] == NOW.replace(microsecond=123000)
    assert doc["f"] == ObjectId("603f7e2b9b1d8c2b4c8b0001")
    assert doc["g"] == 42
    assert doc["h"] == Int64(9007199254740993) and isinstance(doc["h"], Int64)
    assert doc["i"] == Decimal128("1.10")
    assert doc["j"] == datetime(2024, 1, 31, 4, 30, tzinfo=UTC)


def test_chained_calls_become_modifiers(parser: QueryParser) -> None:
    parsed = parser.parse("db.c.find({}).sort({ a: -1 }).skip(5).limit(10).pretty()")
    assert [m.name for m in parsed.modifiers] == ["sort", "skip", "limit", "pretty"]
    assert parsed.modifiers[0].args == ({"a": -1},)


def test_referenced_collections_include_pipeline_sources(parser: QueryParser) -> None:
    parsed = parser.parse("""db.orders.aggregate([
        { $lookup: { from: "users", localField: "userId", foreignField: "userId", as: "u" } },
        { $unionWith: "archive" },
        { $facet: { x: [{ $graphLookup: { from: "shipments", startWith: "$a", connectFromField: "a",
                                           connectToField: "b", as: "g" } }] } },
        { $unionWith: { coll: "inventory", pipeline: [] } } ])""")
    assert parsed.referenced_collections() == ("orders", "users", "archive", "shipments", "inventory")


@pytest.mark.parametrize("query, message, column", [
    ("", "The query is empty", 1),
    ("db.c.find({ a: 1 )", "Expected ',' or '}'", 18),
    ("db.c.find(foo)", "Unknown identifier 'foo'", 11),
    ("db.c.find(); db.d.find()", "Only one query can run at a time", 14),
    ("db.c", "Call a method on the collection", 5),
    ("db.getCollectionNames()", "db.getCollectionNames() is not supported", 4),
    ("db.c.find(/a/g)", "flag 'g' is not supported", 11),
    ('db.c.find({ a: "x })', "Unterminated string", 16),
    ("db.c.find({ a: new Foo() })", "Unknown function 'Foo'", 20),
    ('db.c.find({ a: ISODate("soon") })', "Invalid date", 16),
    ('db.c.find({ a: ObjectId("xyz") })', "24-character hexadecimal", 16),
    ("db.c.find(x => x)", "JavaScript functions", 13),
    ("db.c.find({ a: 1 } /* never closed", "Unterminated /* comment", 20),
    ("db.c.find({ a: /(/ })", "Invalid regular expression", 16),
    ("db.system.users.find()", "Invalid collection name", 4),
    ("db.c.find(" + "[" * 70 + "]" * 70 + ")", "nested too deeply", None),
])
def test_errors_explain_and_point_at_the_problem(parser: QueryParser, query: str, message: str, column) -> None:
    with pytest.raises(QueryFailed) as caught:
        parser.parse(query)
    assert message in caught.value.message
    assert caught.value.details["line"] == 1
    if column is not None:
        assert caught.value.details["column"] == column


def test_error_position_reports_line_and_column_on_later_lines(parser: QueryParser) -> None:
    with pytest.raises(QueryFailed) as caught:
        parser.parse("db.orders.find({\n  status: PAID\n})")
    assert caught.value.details["line"] == 2
    assert caught.value.details["column"] == 11


@pytest.mark.parametrize("operator", ["$where", "$function", "$accumulator"])
def test_javascript_operators_are_rejected_anywhere(parser: QueryParser, operator: str) -> None:
    query = f'db.c.aggregate([{{ $match: {{ $and: [{{ x: 1 }}, {{ "{operator}": "code" }}] }} }}])'
    with pytest.raises(QueryFailed) as caught:
        ForbiddenOperatorPolicy().check(parser.parse(query))
    assert operator in caught.value.message
    assert caught.value.details["operator"] == operator


@pytest.mark.parametrize("query", [
    "db.c.find({ name: /(a+)+$/ })",
    "db.c.find({ name: { $regex: '(\\\\w+\\\\s?)*$' } })",
    "db.c.aggregate([{ $match: { $expr: { $regexMatch: { input: '$n', regex: '(x*)*y' } } } }])",
    "db.c.find({ name: { $regex: '(.*a){10}' } })",
])
def test_catastrophic_regexes_are_refused(parser: QueryParser, query: str) -> None:
    with pytest.raises(QueryFailed, match="nests one repetition"):
        RegexSafetyPolicy().check(parser.parse(query))


@pytest.mark.parametrize("query", [
    "db.c.find({ name: /^Al(ice|an)\\s+[A-Z]\\w*$/i })",
    "db.c.find({ name: { $regex: '(ab){2}c+' } })",
    "db.c.find({ name: { $regex: '(?:foo|bar)baz' } })",
    "db.c.find({ name: { $regex: '[' } })",
])
def test_ordinary_regexes_pass_the_safety_policy(parser: QueryParser, query: str) -> None:
    RegexSafetyPolicy().check(parser.parse(query))


def test_overlong_regexes_are_refused(parser: QueryParser) -> None:
    with pytest.raises(QueryFailed, match="limited to 512"):
        RegexSafetyPolicy().check(parser.parse("db.c.find({ name: { $regex: '" + "a" * 513 + "' } })"))


def test_canonical_form_is_normalised_shell_syntax(parser: QueryParser) -> None:
    parsed = parser.parse("""db['order-items'].find({'status':'PAID', "a.b": {$gte: new Date('2024-01-31')},"""
                          """r: /x/i, id: ObjectId('603f7e2b9b1d8c2b4c8b0001'), n: NumberLong(5),
                          d: NumberDecimal('1.5'), f: 2.50, t: true, z: null},).sort({amount:-1}).limit(5);""")
    assert CanonicalFormatter().format(parsed) == (
        'db.getCollection("order-items").find({ status: "PAID", "a.b": { $gte: ISODate("2024-01-31T00:00:00.000Z") }, '
        'r: /x/i, id: ObjectId("603f7e2b9b1d8c2b4c8b0001"), n: NumberLong("5"), d: NumberDecimal("1.5"), f: 2.5, '
        't: true, z: null }).sort({ amount: -1 }).limit(5)')


def test_canonical_form_round_trips(parser: QueryParser) -> None:
    formatter = CanonicalFormatter()
    first = parser.parse("db.c.aggregate([{$match:{a:{$in:[1,'x',null]}}},{$group:{_id:'$a',n:{$sum:1}}}])")
    again = parser.parse(formatter.format(first))
    assert again.method.args == first.method.args
