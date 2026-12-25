"""Checks a parsed query must pass before it runs (a list of policies)."""

from __future__ import annotations

import re
from re import _constants as sre_constants  # type: ignore[attr-defined]
from re import _parser as sre_parser  # type: ignore[attr-defined]
from typing import Any, Callable, Iterable, Iterator, Protocol

from bson.regex import Regex

from codeleaf.services.mongo_playground.domain.ast import ParsedQuery, walk_values
from codeleaf.services.mongo_playground.domain.errors import query_error


class QueryPolicy(Protocol):
    def check(self, query: ParsedQuery) -> None:
        """Raise ``QueryFailed`` when the query is not allowed."""


class ForbiddenOperatorPolicy:
    """Operators that execute JavaScript on the server are never allowed."""

    FORBIDDEN: dict[str, str] = {
        "$where": "use $expr with aggregation operators instead",
        "$function": "use built-in aggregation operators instead",
        "$accumulator": "use built-in accumulators such as $sum, $push or $addToSet instead",
    }

    def check(self, query: ParsedQuery) -> None:
        for call in query.calls:
            for argument in call.args:
                for key, _ in walk_values(argument):
                    if key in self.FORBIDDEN:
                        raise query_error(f"{key} is not allowed because it runs JavaScript; {self.FORBIDDEN[key]}",
                                          query.source, call.position, operator=key)


class RegexSafetyPolicy:
    """Refuses patterns that can backtrack catastrophically (ReDoS).

    A user's regex runs in-process, so a pattern such as ``(a+)+$`` against a
    long string could pin a worker. Two cheap checks stop that class of input:
    a length cap and a refusal of nested unbounded repetition (a repeated group
    that itself contains a repeat), which is where exponential backtracking
    comes from. Patterns this module cannot parse are left to the engine.
    """

    MAX_LENGTH = 512
    _REPEATS = {sre_constants.MAX_REPEAT, sre_constants.MIN_REPEAT,
                getattr(sre_constants, "POSSESSIVE_REPEAT", sre_constants.MAX_REPEAT)}
    _REGEX_OPERATORS = ("$regexMatch", "$regexFind", "$regexFindAll")

    def check(self, query: ParsedQuery) -> None:
        for call in query.calls:
            for argument in call.args:
                for pattern in self._patterns(argument):
                    problem = self.problem(pattern)
                    if problem:
                        raise query_error(problem, query.source, call.position, operator="$regex")

    @classmethod
    def problem(cls, pattern: str) -> str | None:
        """Why ``pattern`` is refused, or None when it is safe to run."""
        if len(pattern) > cls.MAX_LENGTH:
            return f"Regular expressions are limited to {cls.MAX_LENGTH} characters"
        try:
            tree = sre_parser.parse(pattern)
        except (re.error, RecursionError, OverflowError):
            return None
        if cls._has_nested_repeat(tree, inside_repeat=False):
            return ("This regular expression nests one repetition inside another (for example (a+)+), "
                    "which can take exponential time; rewrite it without the nested quantifier")
        return None

    @classmethod
    def _has_nested_repeat(cls, items: Any, *, inside_repeat: bool) -> bool:
        stack: list[tuple[Any, bool]] = [(items, inside_repeat)]
        while stack:
            node, inside = stack.pop()
            for op, value in node:
                if op in cls._REPEATS:
                    low, high, body = value
                    unbounded = high is sre_constants.MAXREPEAT or high > 1
                    if unbounded and inside:
                        return True
                    stack.append((body, inside or unbounded))
                elif op in _NESTED_PATTERNS:
                    stack.extend((child, inside) for child in _NESTED_PATTERNS[op](value))
        return False

    @classmethod
    def _patterns(cls, value: Any) -> Iterator[str]:
        for key, current in walk_values(value):
            if isinstance(current, Regex):
                yield str(current.pattern)
            elif isinstance(current, re.Pattern):
                yield current.pattern if isinstance(current.pattern, str) else current.pattern.decode(errors="replace")
            elif key == "$regex" and isinstance(current, str):
                yield current
            elif key in cls._REGEX_OPERATORS and isinstance(current, dict) and isinstance(current.get("regex"), str):
                yield current["regex"]


#: Opcode -> the sub-patterns it contains, for the nested-repeat walk (a table,
#: so a newly relevant opcode is one entry, not another ``elif``).
_NESTED_PATTERNS: dict[Any, Callable[[Any], Iterable[Any]]] = {
    sre_constants.SUBPATTERN: lambda value: (value[-1],),
    sre_constants.BRANCH: lambda value: value[1],
    sre_constants.ASSERT: lambda value: (value[1],),
    sre_constants.ASSERT_NOT: lambda value: (value[1],),
    sre_constants.GROUPREF_EXISTS: lambda value: (branch for branch in value[1:] if branch is not None),
}


class PolicyChain:
    def __init__(self, policies: Iterable[QueryPolicy]) -> None:
        self._policies = tuple(policies)

    def check(self, query: ParsedQuery) -> None:
        for policy in self._policies:
            policy.check(query)
