"""SqlQueryEngine behaviour: stateful sandboxes, constraints, limits and safety."""

from __future__ import annotations

import threading

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.config import Env
from codeleaf.common.errors import ServiceUnavailable
from codeleaf.app.testing import Harness
from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.contracts.query_engines import QueryFailed, SqlQueryEngine
from codeleaf.services.sql_playground.application.engine import SqlPlaygroundEngine
from codeleaf.services.sql_playground.application.ports import SandboxFailed
from codeleaf.services.sql_playground.domain.dialect import DialectNormalizer
from codeleaf.services.sql_playground.domain.tables import SandboxLimits, TableInputParser
from codeleaf.services.sql_playground.domain.validation import ScriptValidator
from codeleaf.services.sql_playground.infrastructure.functions import FunctionRegistry
from codeleaf.services.sql_playground.infrastructure.gate import SemaphoreGate
from codeleaf.services.sql_playground.infrastructure.sqlite_sandbox import SqliteSandboxFactory


class _NoCatalog:
    def list(self):
        return []

    def documents(self, name):
        raise AssertionError("the engine must not read the catalog")


@pytest.fixture(scope="module")
def engine() -> SqlPlaygroundEngine:
    return Harness(services=["sql_playground"], fakes={DatasetCatalog: _NoCatalog()}).container.resolve(SqlQueryEngine)


def run(engine, script, tables=None, **kwargs):
    return engine.run(script, {} if tables is None else tables, snapshot=kwargs.pop("snapshot", True), **kwargs)


def rows_as_dicts(result):
    return [dict(zip(result.columns, row, strict=False)) for row in result.rows]


def test_multiple_statements_share_one_sandbox(engine) -> None:
    result = run(engine, "CREATE TABLE notes (id INTEGER, body TEXT);"
                         "INSERT INTO notes VALUES (1, 'keep; semicolon');"
                         "SELECT * FROM notes;")
    assert result.columns == ["id", "body"] and result.rows == [[1, "keep; semicolon"]]
    assert (result.operation, result.statements, result.affected_rows) == ("script", 3, 1)
    assert result.last_operation == "select"
    assert result.tables["notes"]["rows"] == [{"id": 1, "body": "keep; semicolon"}]


def test_common_mysql_compatibility_queries(engine) -> None:
    result = run(engine, "CREATE TABLE users (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50)) ENGINE=InnoDB;"
                         "INSERT INTO users (name) VALUES ('Alice');"
                         "SHOW TABLES;")
    assert result.rows == [["users"]]
    assert result.tables["users"]["rows"] == [{"id": 1, "name": "Alice"}]


def test_snapshot_round_trip_preserves_primary_keys(engine) -> None:
    created = run(engine, "CREATE TABLE students (stu_id INTEGER PRIMARY KEY, stu_name TEXT);")
    first = run(engine, "INSERT INTO students VALUES (1, 'first');", created.tables)
    with pytest.raises(QueryFailed, match="UNIQUE constraint failed"):
        run(engine, "INSERT INTO students VALUES (1, 'duplicate');", first.tables)


def test_composite_keys_foreign_keys_joins_and_aggregates(engine) -> None:
    with pytest.raises(QueryFailed):  # duplicate inline + table primary key is rejected by SQLite
        run(engine, "CREATE TABLE e (id INTEGER PRIMARY KEY, PRIMARY KEY (id));")
    schema = run(engine, "CREATE TABLE departments (id INTEGER PRIMARY KEY, name VARCHAR(50));"
                         "CREATE TABLE employees (id INTEGER, department_id INTEGER, salary DECIMAL(10,2), "
                         "PRIMARY KEY (id), FOREIGN KEY (department_id) REFERENCES departments(id));")
    data = run(engine, "INSERT INTO departments VALUES (1, 'Engineering');"
                       "INSERT INTO employees VALUES (10, 1, 100);"
                       "INSERT INTO employees VALUES (11, 1, 150);"
                       "SELECT d.name, COUNT(e.id) AS headcount, AVG(e.salary) AS average_salary "
                       "FROM departments d LEFT JOIN employees e ON e.department_id = d.id "
                       "GROUP BY d.id, d.name HAVING COUNT(e.id) > 0;", schema.tables)
    assert rows_as_dicts(data) == [{"name": "Engineering", "headcount": 2, "average_salary": 125.0}]
    assert data.tables["employees"]["foreignKeys"] == [
        {"columns": ["department_id"], "table": "departments", "references": ["id"], "onDelete": "NO ACTION",
         "onUpdate": "NO ACTION"}]
    with pytest.raises(QueryFailed, match="FOREIGN KEY constraint failed"):
        run(engine, "INSERT INTO employees VALUES (12, 999, 200);", data.tables)


def test_composite_primary_key_and_unique_index_survive_snapshots(engine) -> None:
    schema = run(engine, "CREATE TABLE enrollment (student_id INTEGER, course_id INTEGER, email TEXT UNIQUE, "
                         "PRIMARY KEY (student_id, course_id)); CREATE INDEX by_course ON enrollment (course_id);")
    assert {i["name"] for i in schema.tables["enrollment"]["indexes"]} >= {"by_course"}
    first = run(engine, "INSERT INTO enrollment VALUES (1, 101, 'a@x');", schema.tables)
    with pytest.raises(QueryFailed, match="UNIQUE constraint failed"):
        run(engine, "INSERT INTO enrollment VALUES (1, 101, 'b@x');", first.tables)
    with pytest.raises(QueryFailed, match="UNIQUE constraint failed"):
        run(engine, "INSERT INTO enrollment VALUES (2, 102, 'a@x');", first.tables)


def test_client_supplied_create_sql_is_never_executed(engine) -> None:
    # The old API ran a snapshot's __create_sql__ verbatim; now only the schema is used.
    snapshot = {"t": {"__create_sql__": "ATTACH DATABASE 'x' AS y", "schema": [{"name": "a", "type": "INTEGER"}],
                      "rows": [{"a": 1}]}}
    assert run(engine, "SELECT a FROM t", snapshot).rows == [[1]]


@pytest.mark.parametrize("snapshot, message", [
    ({"t": {"schema": [{"name": "a", "type": "INTEGER); DROP TABLE x; --"}]}}, "Invalid type"),
    ({"t": {"schema": [{"name": "a"}], "indexes": [{"name": "i", "columns": ["nope"]}]}}, "unknown columns"),
    ({"t": {"schema": [{"name": "a"}], "foreignKeys": [{"columns": ["a"], "table": "u", "onDelete": "EXPLODE"}]}},
     "Invalid foreign key action"),
    ({"sqlite_master": {"schema": [{"name": "a"}]}}, "sqlite_"),
    ({"t": {"schema": []}}, "at least one column"),
    ({"t": "nope"}, "list of rows or a snapshot"),
])
def test_invalid_snapshots_are_rejected(engine, snapshot, message) -> None:
    with pytest.raises(QueryFailed, match=message):
        run(engine, "SELECT 1", snapshot)


def test_hostile_identifiers_are_quoted_not_executed(engine) -> None:
    name = 'x"; DROP TABLE t; --'
    snapshot = {name: {"schema": [{"name": 'c"c', "type": "TEXT", "default": "'d'"}], "rows": [{'c"c': "v"}]},
                "t": [{"a": 1}]}
    result = run(engine, 'SELECT "c""c" FROM "x""; DROP TABLE t; --"; SELECT COUNT(*) FROM t', snapshot)
    assert result.rows == [[1]]
    assert result.tables[name]["schema"][0]["default"] == "'d'"


def test_row_tables_flatten_nested_objects_and_infer_types(engine) -> None:
    tables = {"People List": [{"_id": "a1", "name": "Ada", "address": {"city": "London", "geo": {"lat": 51.5}},
                               "tags": ["x"], "age": 36, "active": True},
                              {"_id": "a2", "name": "Bob", "age": 40.5}]}
    result = run(engine, "SELECT id, address_city, address_geo_lat, tags, age, active FROM people_list ORDER BY id",
                 tables)
    assert result.rows == [["a1", "London", 51.5, '["x"]', 36, 1], ["a2", None, None, None, 40.5, None]]
    schema = {c["name"]: c["type"] for c in result.tables["people_list"]["schema"]}
    assert schema["age"] == "REAL" and schema["active"] == "INTEGER" and schema["name"] == "TEXT"


def test_aliases_expose_tables_under_exam_names(engine) -> None:
    rows = [{"id": 1, "name": "Ada"}]
    result = engine.run("SELECT name FROM students; SELECT * FROM students_csv JOIN dataset_1 USING (id)",
                        {"students": rows}, aliases={"Students CSV": "students", "dataset-1": "students"})
    assert result.rows == [[1, "Ada", "Ada"]]
    assert result.tables is None  # snapshots only when asked for
    with pytest.raises(QueryFailed, match="unknown table"):
        engine.run("SELECT 1", {"students": rows}, aliases={"x": "missing"})


def test_mysql_functions(engine) -> None:
    result = run(engine, "SELECT IF(1 > 0, 'yes', 'no'), CONCAT('a', NULL, 2), YEAR('2024-03-09'), "
                         "MONTH('2024-03-09'), DAY('2024-03-09'), "
                         "DATE_FORMAT('2024-03-09 10:11:12', '%d/%m/%Y %H:%i'), "
                         "'abc' REGEXP '^a', 'abc' REGEXP 'z'")
    assert result.rows == [["yes", "a2", 2024, 3, 9, "09/03/2024 10:11", 1, 0]]


def test_result_limit_and_truncation(engine) -> None:
    tables = {"n": [{"v": i} for i in range(20)]}
    result = run(engine, "SELECT v FROM n ORDER BY v", tables, limit=5)
    assert result.rows == [[0], [1], [2], [3], [4]] and result.truncated is True
    assert run(engine, "SELECT v FROM n", tables, limit=20).truncated is False


def test_engine_never_mutates_or_shares_input(engine) -> None:
    tables = {"n": [{"v": 1}, {"v": 2}]}
    deleted = run(engine, "DELETE FROM n WHERE v > 0", tables)
    assert deleted.affected_rows == 2 and deleted.tables["n"]["rows"] == []
    assert tables == {"n": [{"v": 1}, {"v": 2}]}
    assert run(engine, "SELECT COUNT(*) FROM n", tables).rows == [[2]]


def test_mutations_are_capped_per_statement(engine) -> None:
    tables = {"n": [{"v": i} for i in range(1001)]}
    with pytest.raises(QueryFailed, match="at most 1000 rows"):
        run(engine, "UPDATE n SET v = 0 WHERE v >= 0", tables)


@pytest.mark.parametrize("tables, message", [
    ({"n": [{"v": i} for i in range(10_001)]}, "at most 10000 rows"),
    ({f"t{i}": [] for i in range(101)}, "at most 100 tables"),
    ({"wide": [{f"c{i}": i for i in range(101)}]}, "at most 100 columns"),
    ({"big": [{"text": "x" * 1_000_000} for _ in range(6)]}, "too large"),
])
def test_sandbox_input_limits(engine, tables, message) -> None:
    with pytest.raises(QueryFailed, match=message):
        run(engine, "SELECT 1", tables)


def test_sandbox_growth_is_limited_after_running(engine) -> None:
    tables = {"n": [{"v": i} for i in range(9_500)]}
    with pytest.raises(QueryFailed, match="at most 10000 rows"):
        run(engine, "INSERT INTO n SELECT v FROM n WHERE v < 900", tables)


def test_runaway_queries_are_interrupted() -> None:
    harness = Harness(services=["sql_playground"], fakes={DatasetCatalog: _NoCatalog()},
                      env={"SQL_QUERY_TIMEOUT_SECONDS": "0.2"})
    engine = harness.container.resolve(SqlQueryEngine)
    with pytest.raises(QueryFailed, match="took too long") as caught:
        engine.run("WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM r) SELECT COUNT(*) FROM r", {})
    assert caught.value.details["reason"] == "timeout"


def test_authorizer_backs_up_validation() -> None:
    # Bypass the validator to prove the sandbox itself refuses dangerous statements.
    sandbox = SqliteSandboxFactory(FunctionRegistry.mysql_compatible(), SandboxLimits(), 3).open([], {})
    try:
        sandbox.execute("CREATE TABLE t (a)", fetch=0)
        for sql in ("ATTACH ':memory:' AS x", "PRAGMA foreign_keys = OFF", "BEGIN", "SAVEPOINT s",
                    "CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END", "SELECT load_extension('x')"):
            with pytest.raises(SandboxFailed, match="not authorized|too many attached"):
                sandbox.execute(sql, fetch=0)
        assert sandbox.execute("SELECT name FROM pragma_table_info('x')", fetch=5).rows == []
    finally:
        sandbox.close()


def test_runtime_errors_name_the_statement(engine) -> None:
    with pytest.raises(QueryFailed) as caught:
        run(engine, "SELECT 1; SELECT * FROM missing")
    assert caught.value.message == "Statement 2: no such table: missing"
    assert caught.value.details == {"statement": 2}


def test_gate_bounds_concurrency() -> None:
    gate = SemaphoreGate(concurrency=1, queue_timeout=0.05)
    engine = SqlPlaygroundEngine(
        validator=ScriptValidator(), dialect=DialectNormalizer(), tables=TableInputParser(),
        sandboxes=SqliteSandboxFactory(FunctionRegistry.mysql_compatible(), SandboxLimits(), 3), gate=gate,
        clock=FrozenClock())
    entered, release = threading.Event(), threading.Event()

    def hold() -> None:
        with gate.slot():
            entered.set()
            release.wait(5)

    holder = threading.Thread(target=hold)
    holder.start()
    entered.wait(5)
    try:
        with pytest.raises(ServiceUnavailable):
            engine.run("SELECT 1", {})
    finally:
        release.set()
        holder.join(5)
    assert engine.run("SELECT 1", {}).rows == [[1]]


def test_concurrency_settings_come_from_the_environment() -> None:
    from codeleaf.services.sql_playground.config import SqlPlaygroundConfig

    config = SqlPlaygroundConfig.from_env(Env({"QUERY_EXECUTION_CONCURRENCY": "2",
                                               "QUERY_EXECUTION_QUEUE_TIMEOUT": "3"}))
    assert (config.concurrency, config.queue_timeout_seconds, config.query_timeout_seconds) == (2, 3.0, 3.0)
