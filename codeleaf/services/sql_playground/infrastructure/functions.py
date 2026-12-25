"""MySQL functions SQLite lacks, as a registry of small strategies."""

from __future__ import annotations

import re
import sqlite3
from dataclasses import dataclass
from typing import Any, Callable, Iterable

_DATE = re.compile(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})")
_FORMAT_TOKEN = re.compile(r"%[YmdHis]")
_MAX_PATTERN = 500
_MAX_SUBJECT = 10_000


@dataclass(frozen=True)
class SqlFunction:
    name: str
    arity: int                       # -1 = variadic
    implementation: Callable[..., Any]


def _if(condition: Any, when_true: Any, when_false: Any) -> Any:
    return when_true if condition else when_false


def _concat(*values: Any) -> Any:
    # Kept from the original playground: NULL arguments count as empty strings.
    return "".join("" if v is None else str(v) for v in values)


def _date_part(index: int) -> Callable[[Any], Any]:
    def part(value: Any) -> Any:
        match = _DATE.search(str(value or ""))
        return int(match.group(index)) if match else None
    return part


def _date_format(value: Any, pattern: Any) -> Any:
    if value is None or pattern is None:
        return None
    text = str(value)
    parts = {"%Y": text[0:4], "%m": text[5:7], "%d": text[8:10], "%H": text[11:13], "%i": text[14:16],
             "%s": text[17:19]}
    return _FORMAT_TOKEN.sub(lambda m: parts.get(m.group(0), m.group(0)), str(pattern))


class _Regexp:
    """``x REGEXP pattern`` (SQLite calls regexp(pattern, x)); compiled patterns cached per sandbox registry."""

    def __init__(self, cache_size: int = 64) -> None:
        self._cache: dict[str, re.Pattern] = {}
        self._size = cache_size

    def __call__(self, pattern: Any, value: Any) -> Any:
        if pattern is None or value is None:
            return None
        text = str(pattern)
        if len(text) > _MAX_PATTERN:
            raise ValueError("REGEXP pattern is too long")
        compiled = self._cache.get(text)
        if compiled is None:
            compiled = re.compile(text)
            if len(self._cache) >= self._size:
                self._cache.clear()
            self._cache[text] = compiled
        return 1 if compiled.search(str(value)[:_MAX_SUBJECT]) else 0


class FunctionRegistry:
    def __init__(self, functions: Iterable[SqlFunction] = ()) -> None:
        self._functions: dict[tuple[str, int], SqlFunction] = {}
        for function in functions:
            self.register(function)

    @classmethod
    def mysql_compatible(cls) -> "FunctionRegistry":
        return cls([
            SqlFunction("IF", 3, _if),
            SqlFunction("CONCAT", -1, _concat),
            SqlFunction("YEAR", 1, _date_part(1)),
            SqlFunction("MONTH", 1, _date_part(2)),
            SqlFunction("DAY", 1, _date_part(3)),
            SqlFunction("DATE_FORMAT", 2, _date_format),
            SqlFunction("REGEXP", 2, _Regexp()),
        ])

    def register(self, function: SqlFunction) -> None:
        self._functions[(function.name.upper(), function.arity)] = function

    def install(self, connection: sqlite3.Connection) -> None:
        for function in self._functions.values():
            connection.create_function(function.name, function.arity, function.implementation, deterministic=True)
