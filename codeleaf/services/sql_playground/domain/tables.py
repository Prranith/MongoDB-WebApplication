"""Sandbox table input: plain rows or a snapshot, validated into :class:`TableSpec`.

Two input shapes per table:

* rows      ``[{"id": 1, "address": {"city": "Pune"}}, ...]`` -- nested objects
            flatten to ``address_city``; names become safe lower-case identifiers;
            column types are inferred from the values.
* snapshot  ``{"schema": [{"name", "type", "notnull", "pk", "default"?}], "rows": [...],
            "indexes": [{"name", "columns", "unique"}], "foreignKeys": [...]}`` -- what a
            previous run returned. Names are kept verbatim (and quoted later).

Nothing from the client is ever executed as SQL: CREATE TABLE / CREATE INDEX are
generated from the validated spec (``domain.ddl``).
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any, Mapping

from codeleaf.common.clock import as_utc
from codeleaf.services.sql_playground.domain.identifiers import check_identifier, safe_name

_TYPE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(?:\s+[A-Za-z][A-Za-z0-9_]*){0,3}"
                   r"(?:\s*\(\s*[+-]?\d{1,4}(?:\s*,\s*[+-]?\d{1,4})?\s*\))?$")
_DEFAULT = re.compile(r"^(?:NULL|TRUE|FALSE|CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|[-+]?\d+(?:\.\d+)?"
                      r"(?:[eE][-+]?\d+)?|'(?:[^']|'')*')$", re.IGNORECASE)
_FK_ACTIONS = frozenset({"NO ACTION", "RESTRICT", "SET NULL", "SET DEFAULT", "CASCADE"})


@dataclass(frozen=True)
class SandboxLimits:
    max_rows: int = 10_000          # across every table
    max_tables: int = 100
    max_columns: int = 100          # per table
    max_payload_bytes: int = 5 * 1024 * 1024
    max_mutation_rows: int = 1000   # per INSERT/UPDATE/DELETE statement


@dataclass(frozen=True)
class ColumnSpec:
    name: str
    type: str = ""
    notnull: bool = False
    pk: int = 0                      # position in the primary key, 0 = not part of it
    default: str | None = None       # a validated SQL literal


@dataclass(frozen=True)
class IndexSpec:
    name: str
    columns: tuple[str, ...]
    unique: bool = False


@dataclass(frozen=True)
class ForeignKeySpec:
    columns: tuple[str, ...]
    table: str
    references: tuple[str, ...]
    on_delete: str = "NO ACTION"
    on_update: str = "NO ACTION"


@dataclass(frozen=True)
class TableSpec:
    name: str
    columns: tuple[ColumnSpec, ...]
    rows: tuple[tuple[Any, ...], ...] = ()
    indexes: tuple[IndexSpec, ...] = ()
    foreign_keys: tuple[ForeignKeySpec, ...] = field(default_factory=tuple)


def to_sql_value(value: Any) -> Any:
    """A value SQLite can store: nested data becomes JSON text, dates ISO text."""
    if value is None or isinstance(value, (str, bytes)):
        return value
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, int):
        return int(value) if -(2**63) <= value < 2**63 else str(value)
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, datetime):
        moment = as_utc(value)
        return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, (dict, list, tuple)):
        return json.dumps(value, separators=(",", ":"), default=_json_default)
    return str(value)


def _json_default(value: Any) -> Any:
    converted = to_sql_value(value)
    return converted if not isinstance(converted, bytes) else converted.hex()


def flatten(value: Any, prefix: str = "") -> dict[str, Any]:
    if not isinstance(value, Mapping):
        return {prefix or "value": value}
    out: dict[str, Any] = {}
    for key, item in value.items():
        child = f"{prefix}_{key}" if prefix else str(key)
        if isinstance(item, Mapping) and item:
            out.update(flatten(item, child))
        else:
            out[child] = item
    return out


def infer_type(values: list[Any]) -> str:
    present = [v for v in values if v is not None]
    if not present:
        return "TEXT"
    if all(isinstance(v, int) for v in present):
        return "INTEGER"
    if all(isinstance(v, (int, float)) for v in present):
        return "REAL"
    if all(isinstance(v, bytes) for v in present):
        return "BLOB"
    return "TEXT"


class TableInputParser:
    def __init__(self, limits: SandboxLimits | None = None) -> None:
        self._limits = limits or SandboxLimits()

    def parse_all(self, tables: Mapping[str, Any]) -> list[TableSpec]:
        """Raises ``ValueError`` with a user-facing message for invalid or oversized input."""
        if not isinstance(tables, Mapping):
            raise ValueError("Tables must be an object keyed by table name")
        if len(tables) > self._limits.max_tables:
            raise ValueError(f"A sandbox may contain at most {self._limits.max_tables} tables")
        specs = [self.parse(name, value) for name, value in tables.items()]
        names = [spec.name.lower() for spec in specs]
        if len(set(names)) != len(names):
            raise ValueError("Two tables end up with the same name")
        if sum(len(spec.rows) for spec in specs) > self._limits.max_rows:
            raise ValueError(f"A sandbox may contain at most {self._limits.max_rows} rows")
        return specs

    def parse(self, name: str, value: Any) -> TableSpec:
        if isinstance(value, Mapping) and isinstance(value.get("schema"), list):
            spec = self._snapshot(check_identifier(name, "table"), value)
        elif isinstance(value, (list, tuple)):
            spec = self._rows(safe_name(name), value)
        else:
            raise ValueError(f"Table {name!r} must be a list of rows or a snapshot with a schema")
        if len(spec.columns) > self._limits.max_columns:
            raise ValueError(f"A sandbox table may contain at most {self._limits.max_columns} columns")
        return spec

    # rows ---------------------------------------------------------------
    def _rows(self, table: str, rows: list[Any] | tuple[Any, ...]) -> TableSpec:
        if len(rows) > self._limits.max_rows:
            raise ValueError(f"A sandbox table may contain at most {self._limits.max_rows} rows")
        flattened = [flatten(row) for row in rows]
        originals: dict[str, str] = {}           # original key -> column name
        for row in flattened:
            for key in row:
                if key not in originals:
                    originals[key] = _unique(safe_name(key), set(originals.values()))
                    if len(originals) > self._limits.max_columns:
                        raise ValueError(f"A sandbox table may contain at most {self._limits.max_columns} columns")
        if not originals:
            originals = {"value": "value"}
        keys = list(originals)
        values = [tuple(to_sql_value(row.get(key)) for key in keys) for row in flattened]
        columns = tuple(ColumnSpec(name=originals[key], type=infer_type([v[i] for v in values]))
                        for i, key in enumerate(keys))
        return TableSpec(name=table, columns=columns, rows=tuple(values))

    # snapshot -----------------------------------------------------------
    def _snapshot(self, table: str, snapshot: Mapping[str, Any]) -> TableSpec:
        columns = tuple(self._column(item) for item in snapshot["schema"])
        if not columns:
            raise ValueError(f"Table {table!r} needs at least one column")
        names = [c.name for c in columns]
        if len({n.lower() for n in names}) != len(names):
            raise ValueError(f"Table {table!r} has duplicate column names")
        rows = snapshot.get("rows") or []
        if not isinstance(rows, list):
            raise ValueError(f"Rows of table {table!r} must be a list")
        if len(rows) > self._limits.max_rows:
            raise ValueError(f"A sandbox table may contain at most {self._limits.max_rows} rows")
        return TableSpec(
            name=table, columns=columns, rows=tuple(self._snapshot_row(table, names, row) for row in rows),
            indexes=tuple(self._index(table, names, item) for item in snapshot.get("indexes") or []),
            foreign_keys=tuple(self._foreign_key(names, item) for item in snapshot.get("foreignKeys") or []),
        )

    @staticmethod
    def _column(item: Any) -> ColumnSpec:
        if not isinstance(item, Mapping):
            raise ValueError("Each schema entry must be an object with a name")
        name = check_identifier(item.get("name"), "column")
        column_type = str(item.get("type") or "").strip()
        if column_type and (len(column_type) > 64 or not _TYPE.match(column_type)):
            raise ValueError(f"Invalid type {column_type!r} for column {name!r}")
        default = item.get("default")
        if default is not None:
            default = str(default).strip()
            if not _DEFAULT.match(default):
                default = None  # only literal defaults survive a snapshot
        pk = item.get("pk") or 0
        if isinstance(pk, bool):
            pk = int(pk)
        if not isinstance(pk, int) or not 0 <= pk <= 100:
            raise ValueError(f"Invalid pk value for column {name!r}")
        return ColumnSpec(name=name, type=column_type, notnull=bool(item.get("notnull")), pk=pk, default=default)

    @staticmethod
    def _snapshot_row(table: str, names: list[str], row: Any) -> tuple[Any, ...]:
        if isinstance(row, Mapping):
            return tuple(to_sql_value(row.get(name)) for name in names)
        if isinstance(row, (list, tuple)) and len(row) == len(names):
            return tuple(to_sql_value(value) for value in row)
        raise ValueError(f"Rows of table {table!r} must be objects or arrays matching the schema")

    @staticmethod
    def _index(table: str, names: list[str], item: Any) -> IndexSpec:
        if not isinstance(item, Mapping):
            raise ValueError(f"Invalid index on table {table!r}")
        columns = tuple(item.get("columns") or ())
        if not columns or any(column not in names for column in columns):
            raise ValueError(f"An index on table {table!r} names unknown columns")
        return IndexSpec(name=check_identifier(item.get("name"), "index"), columns=columns,
                         unique=bool(item.get("unique")))

    @staticmethod
    def _foreign_key(names: list[str], item: Any) -> ForeignKeySpec:
        if not isinstance(item, Mapping):
            raise ValueError("Invalid foreign key")
        columns = tuple(item.get("columns") or ())
        references = tuple(item.get("references") or ())
        if not columns or any(column not in names for column in columns) or len(references) not in (0, len(columns)):
            raise ValueError("A foreign key names unknown columns")
        actions = [str(item.get(key) or "NO ACTION").upper() for key in ("onDelete", "onUpdate")]
        if any(action not in _FK_ACTIONS for action in actions):
            raise ValueError("Invalid foreign key action")
        return ForeignKeySpec(columns=columns, table=check_identifier(item.get("table"), "table"),
                              references=tuple(check_identifier(r, "column") for r in references),
                              on_delete=actions[0], on_update=actions[1])


def _unique(name: str, taken: set[str]) -> str:
    candidate, counter = name, 2
    while candidate in taken:
        candidate = f"{name}_{counter}"
        counter += 1
    return candidate
