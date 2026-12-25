"""Value conversions: JSON-safe output, Extended-JSON input, schema type names."""

from __future__ import annotations

import base64
import json
import math
import re
from datetime import UTC, datetime
from typing import Any, Callable, Iterable

from bson import Binary, Decimal128, ObjectId, json_util
from bson.int64 import Int64
from bson.regex import Regex
from bson.timestamp import Timestamp

_EJSON_OPTIONS = json_util.JSONOptions(tz_aware=True, tzinfo=UTC)


def iso_utc(moment: datetime) -> str:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class JsonSafeEncoder:
    """Converts query results to values the JSON encoder accepts.

    ObjectId -> hex string, datetime -> ISO-8601 string, Decimal128 -> string,
    non-finite floats -> "NaN"/"Infinity" (JSON has no such numbers).
    """

    def __init__(self) -> None:
        self._converters: tuple[tuple[type | tuple[type, ...], Callable[[Any], Any]], ...] = (
            (bool, lambda v: v),
            (Int64, int),
            ((int, str), lambda v: v),
            (float, _finite),
            (dict, lambda v: {str(k): self.encode(item) for k, item in v.items()}),
            ((list, tuple), lambda v: [self.encode(item) for item in v]),
            (ObjectId, str),
            (datetime, iso_utc),
            (Decimal128, str),
            (Regex, lambda v: f"/{v.pattern}/{v.flags if isinstance(v.flags, str) else ''}"),
            (re.Pattern, lambda v: f"/{v.pattern}/"),
            (Binary, lambda v: base64.b64encode(bytes(v)).decode()),
            (bytes, lambda v: base64.b64encode(v).decode()),
            (Timestamp, lambda v: {"t": v.time, "i": v.inc}),
        )

    def encode(self, value: Any) -> Any:
        if value is None:
            return None
        for kind, convert in self._converters:
            if isinstance(value, kind):
                return convert(value)
        return str(value)

    def encode_many(self, values: Iterable[Any]) -> list[Any]:
        return [self.encode(value) for value in values]


class ExtendedJsonEncoder:
    """Converts query results to relaxed MongoDB Extended JSON.

    ObjectId -> ``{"$oid": hex}``, datetime -> ``{"$date": ISO-8601}``, as the
    mongo shell and drivers print them. Non-finite floats use ``$numberDouble``.
    """

    def encode(self, value: Any) -> Any:
        return json.loads(json_util.dumps(value))

    def encode_many(self, values: Iterable[Any]) -> list[Any]:
        return [self.encode(value) for value in values]


def _finite(value: float) -> Any:
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    return value


def decode_extended_json(documents: list[Any]) -> list[dict[str, Any]]:
    """Client-supplied Extended JSON (``{"$oid": ...}``, ``{"$date": ...}``) -> BSON values.

    Raises ``ValueError`` for malformed input.
    """
    try:
        decoded = json_util.loads(json.dumps(documents), json_options=_EJSON_OPTIONS)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(f"Invalid Extended JSON: {exc}") from exc
    except Exception as exc:  # noqa: BLE001 - bson raises its own error types for bad $-fields
        raise ValueError("Invalid Extended JSON value") from exc
    if not all(isinstance(doc, dict) for doc in decoded):
        raise ValueError("Every document must be a JSON object")
    return decoded


class SchemaInferrer:
    """Infers ``{dotted.path: [type names]}`` from sample documents."""

    _TYPES: tuple[tuple[type | tuple[type, ...], str], ...] = (
        (bool, "Boolean"), (Int64, "Int64"), (int, "Int32"), (float, "Double"), (str, "String"),
        (datetime, "Date"), (ObjectId, "ObjectId"), (Decimal128, "Decimal128"), ((list, tuple), "Array"),
        (dict, "Object"), ((Regex, re.Pattern), "Regex"), ((Binary, bytes), "Binary"),
    )

    def type_name(self, value: Any) -> str:
        if value is None:
            return "Null"
        for kind, name in self._TYPES:
            if isinstance(value, kind):
                return name
        return type(value).__name__

    def infer(self, documents: Iterable[dict[str, Any]]) -> dict[str, list[str]]:
        fields: dict[str, set[str]] = {}
        for document in documents:
            self._collect(document, "", fields)
        return {path: sorted(types) for path, types in fields.items()}

    def _collect(self, document: dict[str, Any], prefix: str, fields: dict[str, set[str]]) -> None:
        for key, value in document.items():
            path = f"{prefix}.{key}" if prefix else str(key)
            fields.setdefault(path, set()).add(self.type_name(value))
            if isinstance(value, dict):
                self._collect(value, path, fields)
