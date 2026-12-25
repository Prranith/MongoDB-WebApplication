"""Adds the ``$round`` and ``$reduce`` aggregation operators mongomock lacks.

Installed explicitly by ``Module.register`` (never at import time) and
idempotently: a marker on the patched class prevents double wrapping.
"""

from __future__ import annotations

import numbers
from typing import Any

import mongomock.aggregate as mongomock_aggregate
from pymongo.errors import OperationFailure

_MARKER = "_codeleaf_extensions_installed"
_REDUCE_KEYS = frozenset({"input", "initialValue", "in"})


def install_mongomock_extensions() -> bool:
    """Install once per process. Returns True when this call installed them."""
    parser_cls = mongomock_aggregate._Parser
    if getattr(parser_cls, _MARKER, False):
        return False
    original_arithmetic = parser_cls._handle_arithmetic_operator
    original_array = parser_cls._handle_array_operator

    def handle_arithmetic(self: Any, operator: str, values: Any) -> Any:
        if operator == "$round":
            return _round(self, values)
        return original_arithmetic(self, operator, values)

    def handle_array(self: Any, operator: str, value: Any) -> Any:
        if operator == "$reduce":
            return _reduce(self, value)
        return original_array(self, operator, value)

    mongomock_aggregate.arithmetic_operators.add("$round")
    parser_cls._handle_arithmetic_operator = handle_arithmetic
    parser_cls._handle_array_operator = handle_array
    setattr(parser_cls, _MARKER, True)
    return True


def _round(parser: Any, values: Any) -> Any:
    if isinstance(values, (list, tuple)):
        if not 1 <= len(values) <= 2:
            raise OperationFailure("$round takes 1 or 2 arguments")
        parsed = list(parser.parse_many(values))
        number, place = parsed[0], (parsed[1] if len(parsed) > 1 else 0)
    else:
        number, place = parser.parse(values), 0
    if number is None:
        return None
    if not isinstance(number, numbers.Number) or isinstance(number, bool):
        raise OperationFailure("$round needs a number")
    if not isinstance(place, int) or isinstance(place, bool) or not -20 <= place <= 100:
        raise OperationFailure("$round place must be an integer between -20 and 100")
    return round(number, place)


def _reduce(parser: Any, value: Any) -> Any:
    if not isinstance(value, dict):
        raise OperationFailure("$reduce needs an object argument")
    missing = sorted(_REDUCE_KEYS - set(value))
    if missing:
        raise OperationFailure(f"Missing '{missing[0]}' parameter to $reduce")
    unknown = sorted(set(value) - _REDUCE_KEYS)
    if unknown:
        raise OperationFailure(f"Unrecognized parameter to $reduce: {unknown[0]}")
    items = parser.parse(value["input"])
    if items is None:
        return None
    if not isinstance(items, (list, tuple)):
        raise OperationFailure("input to $reduce must be an array")
    accumulator = parser.parse(value["initialValue"])
    for item in items:
        accumulator = mongomock_aggregate._Parser(
            parser._doc_dict, dict(parser._user_vars, value=accumulator, this=item),
            ignore_missing_keys=parser._ignore_missing_keys,
        ).parse(value["in"])
    return accumulator
