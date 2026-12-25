"""A private in-memory SQLite database per run.

Defence in depth on top of statement validation: ATTACH is capped at zero
databases, and while user statements run an authorizer denies transactions,
savepoints, triggers, virtual tables, writable pragmas and load_extension,
and a progress handler enforces the time budget.
"""

from __future__ import annotations

import math
import sqlite3
import time
from typing import Any, Mapping, Sequence

from codeleaf.services.sql_playground.application.ports import SandboxFailed, SandboxTimedOut, StatementOutcome
from codeleaf.services.sql_playground.domain import ddl
from codeleaf.services.sql_playground.domain.identifiers import quote_identifier as q
from codeleaf.services.sql_playground.domain.tables import SandboxLimits, TableSpec
from codeleaf.services.sql_playground.infrastructure.functions import FunctionRegistry

_DENIED_ACTIONS = frozenset({
    sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH, sqlite3.SQLITE_TRANSACTION, sqlite3.SQLITE_SAVEPOINT,
    sqlite3.SQLITE_CREATE_VTABLE, sqlite3.SQLITE_DROP_VTABLE, sqlite3.SQLITE_CREATE_TRIGGER,
    sqlite3.SQLITE_CREATE_TEMP_TRIGGER, sqlite3.SQLITE_DROP_TRIGGER, sqlite3.SQLITE_DROP_TEMP_TRIGGER,
    sqlite3.SQLITE_ANALYZE,
})  # REINDEX is not denied: SQLite authorizes CREATE INDEX with that action code.
_READ_ONLY_PRAGMAS = frozenset({"table_info", "table_xinfo", "index_list", "index_info", "index_xinfo",
                                "foreign_key_list"})
_DENIED_FUNCTIONS = frozenset({"load_extension"})
_PROGRESS_STEPS = 1000


def _authorize(action: int, arg1: str | None, arg2: str | None, _db: str | None, _source: str | None) -> int:
    if action in _DENIED_ACTIONS:
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_PRAGMA and (arg1 or "").lower() not in _READ_ONLY_PRAGMAS:
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_FUNCTION and (arg2 or "").lower() in _DENIED_FUNCTIONS:
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


class SqliteSandbox:
    def __init__(self, connection: sqlite3.Connection, limits: SandboxLimits, timeout_seconds: float) -> None:
        self._conn = connection
        self._limits = limits
        self._deadline = time.monotonic() + timeout_seconds

    def execute(self, sql: str, *, fetch: int) -> StatementOutcome:
        conn = self._conn
        conn.set_authorizer(_authorize)
        conn.set_progress_handler(self._should_interrupt, _PROGRESS_STEPS)
        try:
            before = conn.total_changes
            cursor = conn.execute(sql)
            columns = [d[0] for d in cursor.description or []]
            rows = cursor.fetchmany(fetch) if (fetch and columns) else []
            return StatementOutcome(columns=columns, rows=rows, changes=conn.total_changes - before)
        except (sqlite3.Error, sqlite3.Warning) as exc:
            if self._timed_out():
                raise SandboxTimedOut() from exc
            raise SandboxFailed(str(exc)) from exc
        except OverflowError as exc:
            raise SandboxFailed("A number is too large for SQLite") from exc
        finally:
            conn.set_progress_handler(None, 0)
            conn.set_authorizer(None)

    def snapshot(self) -> dict[str, Any]:
        conn = self._conn
        names = [row[0] for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        if len(names) > self._limits.max_tables:
            raise SandboxFailed(f"A sandbox may contain at most {self._limits.max_tables} tables")
        total = sum(conn.execute(f"SELECT COUNT(*) FROM {q(name)}").fetchone()[0] for name in names)
        if total > self._limits.max_rows:
            raise SandboxFailed(f"A sandbox may contain at most {self._limits.max_rows} rows")
        return {name: self._table(name) for name in names}

    def close(self) -> None:
        self._conn.close()

    # snapshot helpers -----------------------------------------------------
    def _table(self, name: str) -> dict[str, Any]:
        conn = self._conn
        info = conn.execute(f"PRAGMA table_info({q(name)})").fetchall()
        if len(info) > self._limits.max_columns:
            raise SandboxFailed(f"A sandbox table may contain at most {self._limits.max_columns} columns")
        schema = [{"name": cid_name, "type": col_type or "", "notnull": bool(notnull), "pk": pk,
                   "default": default}
                  for _cid, cid_name, col_type, notnull, default, pk in info]
        column_names = [column["name"] for column in schema]
        rows = conn.execute(f"SELECT * FROM {q(name)} LIMIT ?", (self._limits.max_rows,)).fetchall()
        return {"schema": schema,
                "rows": [dict(zip(column_names, (_json_safe(v) for v in row), strict=False)) for row in rows],
                "indexes": self._indexes(name),
                "foreignKeys": self._foreign_keys(name)}

    def _indexes(self, table: str) -> list[dict[str, Any]]:
        indexes = []
        for position, (_seq, index_name, unique, origin, partial) in enumerate(
                self._conn.execute(f"PRAGMA index_list({q(table)})").fetchall()):
            if origin not in ("c", "u") or partial:
                continue
            columns = [row[2] for row in self._conn.execute(f"PRAGMA index_info({q(index_name)})").fetchall()]
            if not columns or any(column is None for column in columns):
                continue  # expression indexes cannot be rebuilt from names
            name = index_name if origin == "c" else f"uq_{table}_{position}"
            indexes.append({"name": name, "columns": columns, "unique": bool(unique)})
        return indexes

    def _foreign_keys(self, table: str) -> list[dict[str, Any]]:
        grouped: dict[int, dict[str, Any]] = {}
        for fk_id, _seq, parent, source, target, on_update, on_delete, _match in self._conn.execute(
                f"PRAGMA foreign_key_list({q(table)})").fetchall():
            entry = grouped.setdefault(fk_id, {"columns": [], "table": parent, "references": [],
                                               "onDelete": on_delete, "onUpdate": on_update})
            entry["columns"].append(source)
            if target is not None:
                entry["references"].append(target)
        return [grouped[key] for key in sorted(grouped)]

    # time budget ----------------------------------------------------------
    def _timed_out(self) -> bool:
        return time.monotonic() >= self._deadline

    def _should_interrupt(self) -> int:
        return 1 if self._timed_out() else 0


class SqliteSandboxFactory:
    def __init__(self, functions: FunctionRegistry, limits: SandboxLimits, timeout_seconds: float) -> None:
        self._functions = functions
        self._limits = limits
        self._timeout = timeout_seconds

    def open(self, tables: Sequence[TableSpec], aliases: Mapping[str, str]) -> SqliteSandbox:
        conn = sqlite3.connect(":memory:", isolation_level=None, check_same_thread=False)
        try:
            conn.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
            self._functions.install(conn)
            # Rows load with foreign keys off so table order does not matter.
            conn.execute("PRAGMA foreign_keys = OFF")
            conn.execute("BEGIN")
            for spec in tables:
                conn.execute(ddl.create_table(spec))
                if spec.rows:
                    conn.executemany(ddl.insert_rows(spec), spec.rows)
            for spec in tables:
                for index in spec.indexes:
                    conn.execute(ddl.create_index(spec.name, index))
            conn.execute("COMMIT")
            for alias, table in aliases.items():
                conn.execute(ddl.create_alias_view(alias, table))
            conn.execute("PRAGMA foreign_keys = ON")
        except (sqlite3.Error, sqlite3.Warning, OverflowError, ValueError) as exc:
            conn.close()
            raise SandboxFailed(str(exc)) from exc
        return SqliteSandbox(conn, self._limits, self._timeout)


def _json_safe(value: Any) -> Any:
    if isinstance(value, bytes):
        return value.hex()
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value
