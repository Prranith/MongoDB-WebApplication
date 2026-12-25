"""Renders a parsed query back to canonical, readable mongo-shell text.

The result is shown to the user as "what we understood", e.g.
``db.orders.find({ status: "PAID" }).sort({ amount: -1 }).limit(5)``.
"""

from __future__ import annotations

import json
import math
import re
from datetime import UTC, datetime
from typing import Any, Callable

from bson import Decimal128, ObjectId
from bson.int64 import Int64
from bson.regex import Regex

from codeleaf.common.clock import as_utc
from codeleaf.services.mongo_playground.domain.ast import MethodCall, ParsedQuery

_BARE_KEY = re.compile(r"^[A-Za-z_$][A-Za-z0-9_$]*$")
_BARE_COLLECTION = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class CanonicalFormatter:
    def __init__(self) -> None:
        # Order matters: bool before int, Int64 before int.
        self._renderers: tuple[tuple[type | tuple[type, ...], Callable[[Any], str]], ...] = (
            (bool, lambda v: "true" if v else "false"),
            (Int64, lambda v: f'NumberLong("{int(v)}")'),
            (int, str),
            (float, _float),
            (str, _string),
            (datetime, _date),
            (ObjectId, lambda v: f'ObjectId("{v}")'),
            (Decimal128, lambda v: f'NumberDecimal("{v}")'),
            (Regex, _regex),
            (dict, self._object),
            ((list, tuple), self._array),
        )

    def format(self, query: ParsedQuery) -> str:
        target = (f"db.{query.collection}" if _BARE_COLLECTION.match(query.collection)
                  else f"db.getCollection({_string(query.collection)})")
        return target + "".join(f".{self._call(call)}" for call in query.calls)

    def value(self, value: Any) -> str:
        if value is None:
            return "null"
        for kind, render in self._renderers:
            if isinstance(value, kind):
                return render(value)
        return _string(str(value))

    def _call(self, call: MethodCall) -> str:
        return f"{call.name}({', '.join(self.value(arg) for arg in call.args)})"

    def _object(self, value: dict) -> str:
        if not value:
            return "{}"
        pairs = ", ".join(f"{_key(k)}: {self.value(v)}" for k, v in value.items())
        return "{ " + pairs + " }"

    def _array(self, value: list) -> str:
        return "[" + ", ".join(self.value(item) for item in value) + "]"


def _key(key: str) -> str:
    return key if _BARE_KEY.match(key) else _string(key)


def _string(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def _float(value: float) -> str:
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    return str(int(value)) if value.is_integer() and abs(value) < 1e16 else repr(value)


def _date(value: datetime) -> str:
    moment = as_utc(value)
    text = moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"
    return f'ISODate("{text}")'


def _regex(value: Regex) -> str:
    flags = value.flags if isinstance(value.flags, str) else _flag_letters(value.flags)
    return f"/{value.pattern}/{flags}"


def _flag_letters(flags: int) -> str:
    letters = {re.IGNORECASE: "i", re.MULTILINE: "m", re.DOTALL: "s", re.VERBOSE: "x", re.UNICODE: "u"}
    return "".join(letter for flag, letter in letters.items() if flags & flag)
