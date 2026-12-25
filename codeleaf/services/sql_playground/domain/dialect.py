"""MySQL -> SQLite dialect normalisation.

Rules are Strategies applied in order. A *statement rule* may replace the
whole statement (``SHOW TABLES`` -> a catalog query) and end the chain; a
*rewrite rule* transforms the text and passes it on. Rewrites only ever see
code: string literals and quoted identifiers are masked first and restored
afterwards, and comments are dropped, so data like ``'INT(11)'`` is never
rewritten.
"""

from __future__ import annotations

import re
from abc import ABC, abstractmethod
from typing import Iterable

from codeleaf.contracts.query_engines import QueryFailed
from codeleaf.services.sql_playground.domain.identifiers import quote_identifier
from codeleaf.services.sql_playground.domain.tokens import SqlTokenKind
from codeleaf.services.sql_playground.domain.validation import ValidatedStatement

_LIST_TABLES = ("SELECT name AS Tables_in_practice_db FROM sqlite_master WHERE type = 'table' "
                "AND name NOT LIKE 'sqlite_%' ORDER BY name")
_DATABASE = "SELECT 'practice_db' AS \"Database\""
_MASK = "\x00{}\x00"
_MASKED = re.compile("\x00(\\d+)\x00")
_WHITESPACE = re.compile(r"\s+")


def _describe(table: str) -> str:
    return ("SELECT name AS Field, type AS Type, CASE WHEN \"notnull\" = 0 THEN 'YES' ELSE 'NO' END AS \"Null\", "
            "CASE WHEN pk > 0 THEN 'PRI' ELSE '' END AS \"Key\", dflt_value AS \"Default\", '' AS Extra "
            f"FROM pragma_table_info({_literal(table)})")


def _literal(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


class StatementRule(ABC):
    """Replaces a whole statement, or returns None to pass."""

    @abstractmethod
    def replace(self, item: ValidatedStatement) -> str | None: ...


class DatabaseNoopRule(StatementRule):
    """CREATE/DROP DATABASE and USE are accepted and do nothing (there is one practice database)."""

    def replace(self, item: ValidatedStatement) -> str | None:
        words = [t.word for t in item.statement.significant[:2]]
        if words[:1] == ["use"] or (words[:1] in (["create"], ["drop"]) and words[1:2] in (["database"], ["schema"])):
            return _DATABASE
        return None


class ShowRule(StatementRule):
    def replace(self, item: ValidatedStatement) -> str | None:
        if item.leading != "show":
            return None
        tokens = item.statement.significant
        words = [t.word for t in tokens]
        if words in (["show", "tables"], ["show", "full", "tables"]):
            return _LIST_TABLES
        if words in (["show", "databases"], ["show", "schemas"]):
            return _DATABASE
        if words[:3] in (["show", "columns", "from"], ["show", "fields", "from"]) and len(tokens) == 4 \
                and tokens[3].identifier:
            return _describe(tokens[3].identifier)
        raise QueryFailed("Supported SHOW statements: SHOW TABLES, SHOW DATABASES, SHOW COLUMNS FROM <table>",
                          details={"statement": item.statement.number})


class DescribeRule(StatementRule):
    def replace(self, item: ValidatedStatement) -> str | None:
        if item.leading not in ("describe", "desc"):
            return None
        tokens = item.statement.significant
        if len(tokens) != 2 or not tokens[1].identifier:
            raise QueryFailed("DESCRIBE needs exactly one table name", details={"statement": item.statement.number})
        return _describe(tokens[1].identifier)


class RewriteRule(ABC):
    """Transforms masked statement text (strings/quoted names are placeholders)."""

    applies_to: frozenset[str] | None = None   # statement kinds; None = all

    def applies(self, item: ValidatedStatement) -> bool:
        return self.applies_to is None or item.kind in self.applies_to

    @abstractmethod
    def rewrite(self, text: str) -> str: ...


class RegexRewrite(RewriteRule):
    def __init__(self, replacements: Iterable[tuple[str, str]], applies_to: Iterable[str] | None = None) -> None:
        self._replacements = tuple((re.compile(pattern, re.IGNORECASE), repl) for pattern, repl in replacements)
        self.applies_to = frozenset(applies_to) if applies_to is not None else None

    def rewrite(self, text: str) -> str:
        for pattern, replacement in self._replacements:
            text = pattern.sub(replacement, text)
        return text


class OnDuplicateKeyRewrite(RewriteRule):
    """``INSERT ... ON DUPLICATE KEY UPDATE ...`` becomes ``INSERT OR REPLACE ...``."""

    applies_to = frozenset({"insert"})
    _CLAUSE = re.compile(r"\s+ON\s+DUPLICATE\s+KEY\s+UPDATE\b[\s\S]*$", re.IGNORECASE)
    _INSERT = re.compile(r"^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\b", re.IGNORECASE)

    def rewrite(self, text: str) -> str:
        if not self._CLAUSE.search(text):
            return text
        return self._INSERT.sub("INSERT OR REPLACE INTO", self._CLAUSE.sub("", text), count=1)


def default_rewrites() -> list[RewriteRule]:
    return [
        RegexRewrite([(r"^\s*TRUNCATE\s+(?:TABLE\s+)?", "DELETE FROM ")]),
        RegexRewrite([(r"\bINSERT\s+IGNORE\b", "INSERT OR IGNORE")], applies_to={"insert"}),
        OnDuplicateKeyRewrite(),
        RegexRewrite([  # column types and table options, only in DDL
            (r"\bAUTO_INCREMENT\s*=\s*\d+", ""),
            (r"\bAUTO_INCREMENT\b", ""),
            (r"\b(?:UNSIGNED|ZEROFILL)\b", ""),
            (r"\b(?:TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT)(?:\s*\(\s*\d+\s*\))?(?![\w(])", "INTEGER"),
            (r"\b(?:VARCHAR|CHAR|NVARCHAR|NCHAR)\s*\(\s*\d+\s*\)", "TEXT"),
            (r"\b(?:TINYTEXT|MEDIUMTEXT|LONGTEXT)\b", "TEXT"),
            (r"\b(?:DATETIME|TIMESTAMP|DATE|TIME|YEAR)\b(?!\s*\()", "TEXT"),
            (r"\b(?:DECIMAL|NUMERIC)\s*\([^)]*\)", "REAL"),
            (r"\b(?:DOUBLE(?:\s+PRECISION)?|FLOAT)\b(?:\s*\([^)]*\))?", "REAL"),
            (r"\bENUM\s*\([^)]*\)", "TEXT"),
            (r"\bUNIQUE\s+(?:KEY|INDEX)(?:\s+[\w\x00]+)?", "UNIQUE"),
            (r",\s*(?:KEY|INDEX)(?:\s+[\w\x00]+)?\s*\([^)]*\)", ""),
            (r"\)\s*ENGINE\s*=\s*\w+", ")"),
            (r"\s+ENGINE\s*=\s*\w+", ""),
            (r"\s+(?:DEFAULT\s+)?(?:CHARSET|CHARACTER\s+SET)\s*=?\s*\w+", ""),
            (r"\s+COLLATE\s*=?\s*\w+", ""),
        ], applies_to={"create", "alter"}),
        RegexRewrite([(r"\bNOW\s*\(\s*\)", "CURRENT_TIMESTAMP")]),
        RegexRewrite([(r"\bLIMIT\s+(\d+)\s*,\s*(\d+)\b", r"LIMIT \2 OFFSET \1")], applies_to={"select", "insert",
                                                                                              "update", "delete"}),
    ]


def default_statement_rules() -> list[StatementRule]:
    return [DatabaseNoopRule(), ShowRule(), DescribeRule()]


class DialectNormalizer:
    def __init__(self, statement_rules: Iterable[StatementRule] | None = None,
                 rewrites: Iterable[RewriteRule] | None = None) -> None:
        self._statement_rules = tuple(statement_rules if statement_rules is not None else default_statement_rules())
        self._rewrites = tuple(rewrites if rewrites is not None else default_rewrites())

    def normalize(self, item: ValidatedStatement) -> str:
        for rule in self._statement_rules:
            replaced = rule.replace(item)
            if replaced is not None:
                return replaced
        masked, literals = self._mask(item)
        for rewrite in self._rewrites:
            if rewrite.applies(item):
                masked = rewrite.rewrite(masked)
        masked = _WHITESPACE.sub(" ", masked).strip()
        return _MASKED.sub(lambda m: literals[int(m.group(1))], masked)

    @staticmethod
    def _mask(item: ValidatedStatement) -> tuple[str, list[str]]:
        parts: list[str] = []
        literals: list[str] = []
        for token in item.statement.tokens:
            if token.kind is SqlTokenKind.COMMENT:
                parts.append(" ")
            elif token.kind in (SqlTokenKind.STRING, SqlTokenKind.QUOTED_IDENT):
                text = token.text
                if token.kind is SqlTokenKind.QUOTED_IDENT and text[0] in "`[":
                    text = quote_identifier(token.identifier)  # MySQL `name` / [name] -> "name"
                parts.append(_MASK.format(len(literals)))
                literals.append(text)
            else:
                parts.append(token.text)
        return "".join(parts), literals
