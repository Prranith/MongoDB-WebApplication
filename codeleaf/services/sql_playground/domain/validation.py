"""Statement validation as a Chain of Responsibility.

Each rule inspects one statement's tokens, may refine its classification and
passes it on; the first rule that objects stops the chain with
``QueryFailed``. New rules are added by linking another handler.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, replace

from codeleaf.contracts.query_engines import QueryFailed
from codeleaf.services.sql_playground.domain.script import ScriptSplitter, Statement

MUTATING_KINDS = frozenset({"insert", "update", "delete", "replace"})


@dataclass(frozen=True)
class ValidatedStatement:
    statement: Statement
    kind: str                   # select | insert | update | delete | replace | create | alter | drop
    leading: str = ""           # the statement's first keyword as written (show, describe, truncate...)

    @property
    def mutates_rows(self) -> bool:
        return self.kind in MUTATING_KINDS


class StatementRule(ABC):
    def __init__(self) -> None:
        self._next: StatementRule | None = None

    def then(self, rule: StatementRule) -> StatementRule:
        self._next = rule
        return rule

    def handle(self, item: ValidatedStatement) -> ValidatedStatement:
        item = self.check(item)
        return self._next.handle(item) if self._next else item

    @abstractmethod
    def check(self, item: ValidatedStatement) -> ValidatedStatement: ...

    @staticmethod
    def fail(item: ValidatedStatement, message: str) -> QueryFailed:
        return QueryFailed(message, details={"statement": item.statement.number})


class BlockedKeywordRule(StatementRule):
    """Rejects sandbox escapes, matching keywords only in keyword position.

    A column called ``release`` or a string ``'commit'`` is fine; the
    statement ``RELEASE sp`` or ``CREATE TRIGGER`` is not.
    """

    LEADING = frozenset({"attach", "detach", "pragma", "vacuum", "begin", "commit", "end", "rollback", "savepoint",
                         "release", "reindex", "analyze"})
    AFTER_CREATE = frozenset({"trigger", "virtual"})
    AFTER_DROP = frozenset({"trigger"})
    FUNCTIONS = frozenset({"load_extension"})

    def check(self, item: ValidatedStatement) -> ValidatedStatement:
        tokens = item.statement.significant
        words = [t.word for t in tokens]
        if words and words[0] in self.LEADING:
            raise self.fail(item, f"{words[0].upper()} is not allowed in the sandbox")
        if words[:1] == ["create"]:
            modifiers = [w for w in words[1:3] if w in ("temp", "temporary")]
            keyword = words[1 + len(modifiers)] if len(words) > 1 + len(modifiers) else ""
            if keyword in self.AFTER_CREATE:
                raise self.fail(item, f"CREATE {keyword.upper()} is not allowed in the sandbox")
        if words[:2] == ["drop", "trigger"]:
            raise self.fail(item, "DROP TRIGGER is not allowed in the sandbox")
        for index, token in enumerate(tokens[:-1]):
            if token.word in self.FUNCTIONS and tokens[index + 1].text == "(":
                raise self.fail(item, f"{token.text}() is not allowed in the sandbox")
        return item


class AllowedStartRule(StatementRule):
    STARTS: dict[str, str] = {
        "select": "select", "with": "select", "insert": "insert", "update": "update",
        "delete": "delete", "replace": "replace", "create": "create", "alter": "alter", "drop": "drop",
        "show": "select", "describe": "select", "desc": "select", "use": "select",
        "truncate": "delete",
    }
    _DML = ("select", "insert", "update", "delete", "replace")

    def check(self, item: ValidatedStatement) -> ValidatedStatement:
        first = item.statement.first_word
        if first not in self.STARTS:
            raise self.fail(item, "Supported SQL starts with SELECT, WITH, INSERT, UPDATE, DELETE, REPLACE, CREATE, "
                                  "ALTER, DROP, TRUNCATE, SHOW, DESCRIBE or USE")
        kind = self.STARTS[first]
        if first == "with":
            # The statement after the CTEs decides: WITH x AS (...) DELETE FROM ...
            body = [t.word for _, t in item.statement.top_level() if t.word in self._DML]
            kind = body[0] if body else "select"
        return replace(item, kind=kind, leading=first)


class TopLevelWhereRule(StatementRule):
    """UPDATE and DELETE must say which rows; a WHERE inside a subquery does not count."""

    def check(self, item: ValidatedStatement) -> ValidatedStatement:
        if item.kind not in ("update", "delete") or item.leading == "truncate":
            return item
        seen_verb = False
        for _, token in item.statement.top_level():
            if token.word == item.kind:
                seen_verb = True
            elif seen_verb and token.word == "where":
                return item
        raise self.fail(item, f"{item.kind.upper()} requires a WHERE clause for safety")


def default_rules() -> StatementRule:
    head = BlockedKeywordRule()
    head.then(AllowedStartRule()).then(TopLevelWhereRule())
    return head


class ScriptValidator:
    def __init__(self, *, max_chars: int = 100_000, rules: StatementRule | None = None,
                 splitter: ScriptSplitter | None = None) -> None:
        self._max_chars = max_chars
        self._rules = rules or default_rules()
        self._splitter = splitter or ScriptSplitter()

    def validate(self, script: str) -> list[ValidatedStatement]:
        text = (script or "").lstrip("\ufeff").strip() if isinstance(script, str) else ""
        if not text:
            raise QueryFailed("SQL query is required")
        if len(text) > self._max_chars:
            raise QueryFailed(f"SQL query is too large (at most {self._max_chars:,} characters)")
        statements = self._splitter.split(text)
        if not statements:
            raise QueryFailed("SQL query is required")
        return [self._rules.handle(ValidatedStatement(statement=s, kind="")) for s in statements]
