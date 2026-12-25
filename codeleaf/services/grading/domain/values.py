"""Canonical forms for query results, so equal data compares equal.

Query engines render BSON types as JSON-safe values, and answer keys may have
been frozen by a different engine version, so the same datum can arrive as an
``ObjectId`` or its hex string, a ``datetime`` or an ISO string, ``2`` or
``2.0``, ``{"$oid": ...}`` or a plain string. :func:`canonical` maps every one
of those forms onto one hashable value:

* mappings compare regardless of key order;
* integers and integral floats are equal (``2 == 2.0``); other floats are
  rounded to 6 decimal places; booleans never equal numbers;
* ``ObjectId``, ``{"$oid": s}`` and ``s`` are equal;
* ``datetime``, ``{"$date": ...}`` and ISO-8601 strings are equal when they
  denote the same instant (naive values are taken as UTC);
* extended-JSON numbers (``{"$numberLong": "5"}``) are numbers;
* a generated document id (``_id`` holding an ObjectId) is ignored, because
  datasets are re-inserted per run; any other ``_id`` (a ``$group`` key) counts.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Hashable, Iterable, Mapping, Sequence
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

_OBJECT_ID_HEX = re.compile(r"^[0-9a-fA-F]{24}$")
_ISO_DATETIME = re.compile(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}")
_EXTENDED_NUMBERS = ("$numberInt", "$numberLong", "$numberDouble", "$numberDecimal")
_FLOAT_DIGITS = 6


def canonical(value: Any) -> Hashable:
    """A hashable, order-independent representation of one value."""
    if value is None:
        return ("null",)
    if isinstance(value, bool):
        return ("bool", value)
    if isinstance(value, int | float | Decimal):
        return _number(value)
    if isinstance(value, datetime):
        return ("time", _utc_iso(value))
    if isinstance(value, date):
        return ("time", _utc_iso(datetime(value.year, value.month, value.day)))
    if _is_object_id(value):
        return ("str", str(value))
    if isinstance(value, str):
        return _string(value)
    if isinstance(value, Mapping):
        return _mapping(value)
    if isinstance(value, bytes | bytearray):
        return ("bytes", bytes(value))
    if isinstance(value, Iterable):
        return ("list", tuple(canonical(item) for item in value))
    return ("str", str(value))


def canonical_document(document: Any) -> Hashable:
    """A result document's canonical form, ignoring a generated ``_id``."""
    if isinstance(document, Mapping) and _is_generated_id(document.get("_id", None)):
        document = {key: item for key, item in document.items() if key != "_id"}
    return canonical(document)


def same_documents(actual: Sequence[Any], expected: Sequence[Any], *, order_sensitive: bool) -> bool:
    return _same([canonical_document(d) for d in actual], [canonical_document(d) for d in expected], order_sensitive)


def same_rows(actual: Sequence[Sequence[Any]], expected: Sequence[Sequence[Any]], *, order_sensitive: bool) -> bool:
    return _same([canonical(tuple(row)) for row in actual], [canonical(tuple(row)) for row in expected],
                 order_sensitive)


def same_columns(actual: Sequence[str], expected: Sequence[str]) -> bool:
    return [str(c).strip().lower() for c in actual] == [str(c).strip().lower() for c in expected]


def _same(actual: list[Hashable], expected: list[Hashable], order_sensitive: bool) -> bool:
    if len(actual) != len(expected):
        return False
    return actual == expected if order_sensitive else Counter(actual) == Counter(expected)


def _number(value: int | float | Decimal) -> Hashable:
    number = float(value) if isinstance(value, Decimal) else value
    if isinstance(number, float):
        if number != number or number in (float("inf"), float("-inf")):
            return ("num", str(number))
        if number.is_integer():
            return ("num", int(number))
        return ("num", round(number, _FLOAT_DIGITS))
    return ("num", number)


def _string(value: str) -> Hashable:
    if _ISO_DATETIME.match(value):
        parsed = _parse_iso(value)
        if parsed is not None:
            return ("time", _utc_iso(parsed))
    return ("str", value)


def _mapping(value: Mapping[Any, Any]) -> Hashable:
    if len(value) == 1:
        (key, inner), = value.items()
        if key == "$oid":
            return ("str", str(inner))
        if key == "$date":
            return _extended_date(inner)
        if key in _EXTENDED_NUMBERS:
            try:
                return _number(Decimal(str(inner)))
            except ArithmeticError:
                return ("str", str(inner))
    return ("map", tuple(sorted((str(k), canonical(v)) for k, v in value.items())))


def _extended_date(inner: Any) -> Hashable:
    if isinstance(inner, Mapping) and "$numberLong" in inner:
        inner = int(str(inner["$numberLong"]))
    if isinstance(inner, int | float) and not isinstance(inner, bool):
        return ("time", _utc_iso(datetime.fromtimestamp(inner / 1000, tz=UTC)))
    return canonical(inner)


def _parse_iso(text: str) -> datetime | None:
    try:
        return datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
    except ValueError:
        return None


def _utc_iso(moment: datetime) -> str:
    aware = moment.replace(tzinfo=UTC) if moment.tzinfo is None else moment.astimezone(UTC)
    # Millisecond precision: BSON dates carry no more than that.
    return aware.strftime("%Y-%m-%dT%H:%M:%S.") + f"{aware.microsecond // 1000:03d}Z"


def _is_object_id(value: Any) -> bool:
    return type(value).__name__ == "ObjectId" and _OBJECT_ID_HEX.match(str(value)) is not None


def _is_generated_id(value: Any) -> bool:
    if _is_object_id(value):
        return True
    if isinstance(value, Mapping) and set(value) == {"$oid"}:
        return True
    return isinstance(value, str) and _OBJECT_ID_HEX.match(value) is not None
