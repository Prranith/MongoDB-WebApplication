"""Statement splitting, validation chain and MySQL dialect normalisation."""

from __future__ import annotations

import pytest

from codeleaf.contracts.query_engines import QueryFailed
from codeleaf.services.sql_playground.domain.dialect import DialectNormalizer
from codeleaf.services.sql_playground.domain.script import ScriptSplitter
from codeleaf.services.sql_playground.domain.validation import ScriptValidator

validator = ScriptValidator()


def kinds(script: str) -> list[str]:
    return [item.kind for item in validator.validate(script)]


def normalized(script: str) -> str:
    (item,) = validator.validate(script)
    return DialectNormalizer().normalize(item)


def test_leading_line_and_block_comments_are_allowed() -> None:
    assert kinds("-- SQL query\nSELECT * FROM users;") == ["select"]
    assert kinds("/* read-only */\nSELECT * FROM users") == ["select"]
    assert kinds("# mysql comment\nSELECT 1") == ["select"]


@pytest.mark.parametrize("script", ["", "   ", "-- only a comment", "/* c */ ; ;"])
def test_empty_or_comment_only_scripts_are_rejected(script: str) -> None:
    with pytest.raises(QueryFailed, match="SQL query is required"):
        validator.validate(script)


def test_splitter_keeps_semicolons_inside_strings_identifiers_and_comments() -> None:
    statements = ScriptSplitter().split(
        "INSERT INTO t VALUES ('a;b', \"c;d\", `e;f`, [g;h]); -- x; y\nSELECT 1 /* ; */; ")
    assert [s.first_word for s in statements] == ["insert", "select"]
    assert statements[0].text == "INSERT INTO t VALUES ('a;b', \"c;d\", `e;f`, [g;h])"


@pytest.mark.parametrize("script, message", [
    ("SELECT 'unterminated", "Unterminated SQL string"),
    ("SELECT 1 /* never closed", "Unterminated SQL comment"),
    ('SELECT "open', "Unterminated quoted identifier"),
])
def test_unterminated_tokens_are_rejected(script: str, message: str) -> None:
    with pytest.raises(QueryFailed, match=message):
        validator.validate(script)


def test_overlong_scripts_are_rejected() -> None:
    with pytest.raises(QueryFailed, match="too large"):
        validator.validate("SELECT '" + "x" * 100_001 + "'")


@pytest.mark.parametrize("script", [
    "ATTACH DATABASE ':memory:' AS other", "DETACH other", "PRAGMA foreign_keys = OFF", "VACUUM",
    "BEGIN", "COMMIT", "ROLLBACK", "SAVEPOINT sp", "RELEASE sp", "REINDEX t",
    "CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END", "CREATE TEMP TRIGGER tr AFTER INSERT ON t",
    "DROP TRIGGER tr", "CREATE VIRTUAL TABLE v USING fts5(x)", "SELECT load_extension('evil')",
])
def test_sandbox_escapes_are_blocked(script: str) -> None:
    with pytest.raises(QueryFailed, match="not allowed"):
        validator.validate(script)


@pytest.mark.parametrize("script", [
    "SELECT release, \"commit\", `pragma` FROM releases WHERE note = 'begin; rollback; attach'",
    "CREATE TABLE releases (release TEXT, trigger_name TEXT, virtual INTEGER)",
    "UPDATE t SET release = 'vacuum' WHERE begin = 1",
    "SELECT * FROM t -- attach database 'x'",
])
def test_blocked_words_used_as_names_or_data_are_fine(script: str) -> None:
    validator.validate(script)  # the old regex rejected all of these


@pytest.mark.parametrize("script", ["EXPLAIN SELECT 1", "GRANT ALL ON t TO u", "LOCK TABLES t READ", "VALUES (1)"])
def test_only_known_statement_starts_are_allowed(script: str) -> None:
    with pytest.raises(QueryFailed, match="Supported SQL starts with"):
        validator.validate(script)


def test_statement_kinds() -> None:
    assert kinds("SHOW TABLES; DESC t; USE db; TRUNCATE TABLE t; REPLACE INTO t VALUES (1)") == [
        "select", "select", "select", "delete", "replace"]
    assert kinds("WITH x AS (SELECT 1) SELECT * FROM x") == ["select"]
    assert kinds("WITH x AS (SELECT id FROM t WHERE id IN (SELECT 1)) DELETE FROM t WHERE id IN x") == ["delete"]
    assert kinds("CREATE TABLE a (id INT); ALTER TABLE a ADD b INT; DROP TABLE a") == ["create", "alter", "drop"]


@pytest.mark.parametrize("script", [
    "DELETE FROM t",
    "UPDATE t SET a = 1",
    "UPDATE t SET a = (SELECT b FROM u WHERE u.id = 1)",       # WHERE only inside a subquery
    "DELETE FROM t ORDER BY (SELECT 1 FROM u WHERE x) LIMIT 1",
    "WITH c AS (SELECT * FROM t WHERE a = 1) UPDATE t SET a = 2",
])
def test_update_and_delete_need_a_top_level_where(script: str) -> None:
    with pytest.raises(QueryFailed, match="requires a WHERE clause"):
        validator.validate(script)


def test_top_level_where_is_accepted() -> None:
    assert kinds("UPDATE t SET a = (SELECT 1) WHERE id = 3; DELETE FROM t WHERE id IN (SELECT 1)") == [
        "update", "delete"]
    assert kinds("TRUNCATE t") == ["delete"]


def test_errors_name_the_failing_statement() -> None:
    with pytest.raises(QueryFailed) as caught:
        validator.validate("SELECT 1; SELECT 2; PRAGMA x")
    assert caught.value.details == {"statement": 3}


@pytest.mark.parametrize("mysql, sqlite", [
    ("SHOW TABLES", "FROM sqlite_master"),
    ("CREATE DATABASE shop", "SELECT 'practice_db'"),
    ("USE shop", "SELECT 'practice_db'"),
    ("DESCRIBE `orders`", "pragma_table_info('orders')"),
    ("SHOW COLUMNS FROM orders", "pragma_table_info('orders')"),
    ("TRUNCATE TABLE logs", "DELETE FROM logs"),
    ("INSERT IGNORE INTO t VALUES (1)", "INSERT OR IGNORE INTO t VALUES (1)"),
    ("INSERT INTO t (id, n) VALUES (1, 2) ON DUPLICATE KEY UPDATE n = 3",
     "INSERT OR REPLACE INTO t (id, n) VALUES (1, 2)"),
    ("SELECT * FROM t LIMIT 10, 5", "SELECT * FROM t LIMIT 5 OFFSET 10"),
    ("SELECT NOW()", "SELECT CURRENT_TIMESTAMP"),
])
def test_dialect_rewrites(mysql: str, sqlite: str) -> None:
    assert sqlite in normalized(mysql)


def test_ddl_type_mapping_and_table_options() -> None:
    result = normalized("CREATE TABLE users (id INT(11) UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50), "
                        "price DECIMAL(10,2), born DATETIME, kind ENUM('a','b'), score DOUBLE, "
                        "UNIQUE KEY uq_name (name), KEY idx_born (born)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 "
                        "AUTO_INCREMENT=5")
    assert result == ("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, price REAL, born TEXT, kind TEXT, "
                      "score REAL, UNIQUE (name))")


def test_rewrites_never_touch_string_literals_or_non_ddl() -> None:
    assert normalized("INSERT INTO t VALUES ('INT(11) LIMIT 1, 2 NOW()')") == \
        "INSERT INTO t VALUES ('INT(11) LIMIT 1, 2 NOW()')"
    assert normalized("SELECT DATE('now'), TIME('now')") == "SELECT DATE('now'), TIME('now')"


def test_backticks_become_standard_quotes_and_comments_are_dropped() -> None:
    assert normalized("SELECT `first name` FROM `my table` -- trailing") == 'SELECT "first name" FROM "my table"'


def test_unsupported_show_is_explained() -> None:
    with pytest.raises(QueryFailed, match="Supported SHOW statements"):
        normalized("SHOW PROCESSLIST")
