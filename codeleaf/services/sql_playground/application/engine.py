"""The SQL query engine: validate -> normalise dialect -> run in a private SQLite database.

Implements ``contracts.query_engines.SqlQueryEngine`` for the playground API,
exams and grading. Every call builds its own in-memory database from the
tables it is given, so nothing is shared between calls.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping, Sequence
from typing import Any

from codeleaf.common import progress
from codeleaf.common.clock import Clock
from codeleaf.common.errors import AppError
from codeleaf.contracts.query_engines import QueryFailed, SqlQueryResult
from codeleaf.services.sql_playground.application.ports import (
    ExecutionGate,
    SandboxFailed,
    SandboxTimedOut,
    SqlSandbox,
    SqlSandboxFactory,
    StatementOutcome,
)
from codeleaf.services.sql_playground.domain.dialect import DialectNormalizer
from codeleaf.services.sql_playground.domain.identifiers import safe_name
from codeleaf.services.sql_playground.domain.tables import SandboxLimits, TableInputParser, TableSpec
from codeleaf.services.sql_playground.domain.validation import ScriptValidator, ValidatedStatement


class SqlPlaygroundEngine:
    MAX_LIMIT = 10_000

    def __init__(self, *, validator: ScriptValidator, dialect: DialectNormalizer, tables: TableInputParser,
                 sandboxes: SqlSandboxFactory, gate: ExecutionGate, clock: Clock,
                 limits: SandboxLimits | None = None, timeout_seconds: float = 3.0) -> None:
        self._validator = validator
        self._dialect = dialect
        self._tables = tables
        self._sandboxes = sandboxes
        self._gate = gate
        self._clock = clock
        self._limits = limits or SandboxLimits()
        self._timeout = timeout_seconds

    def run(self, script: str, tables: Mapping[str, Sequence[Mapping[str, Any]]], *, limit: int = 500,
            aliases: Mapping[str, str] | None = None, snapshot: bool = False) -> SqlQueryResult:
        """``snapshot=True`` also returns every resulting table (the playground keeps state in the browser)."""
        try:
            result = self._run(script, tables, limit=limit, aliases=aliases or {}, snapshot=snapshot)
        except AppError as exc:
            progress.report(1.0, "The query failed", exc.message, "error")
            raise
        progress.report(1.0, "Execution finished", f"SQLite · {result.duration_ms:.0f} ms", "done")
        return result

    def _run(self, script: str, tables: Mapping[str, Any], *, limit: int, aliases: Mapping[str, str],
             snapshot: bool) -> SqlQueryResult:
        progress.report(0.05, "Checking the SQL", _count(len(script.strip().splitlines()), "line"), "validate")
        statements = self._validator.validate(script)
        plan = [(item, self._dialect.normalize(item)) for item in statements]
        progress.report(0.15, "Reading the tables", _count(len(tables), "table"), "prepare")
        specs = self._parse_tables(tables)
        views = self._views(aliases, tables, specs)
        bounded = max(1, min(int(limit), self.MAX_LIMIT))
        started = self._clock.monotonic()
        with self._gate.slot():
            progress.report(0.3, "Loading the data into a private SQLite database",
                            _count(sum(len(spec.rows) for spec in specs), "row"), "load")
            sandbox = self._open(specs, views)
            try:
                last, affected = self._execute(sandbox, plan, bounded)
                if snapshot:
                    progress.report(0.85, "Saving the state of your tables", "", "save")
                tables_out = self._snapshot(sandbox) if snapshot else None
            finally:
                sandbox.close()
        shown = _count(min(len(last.rows), bounded), "row") if last.columns else _count(affected, "row") + " changed"
        progress.report(0.95, "Preparing the result", shown, "format")
        return SqlQueryResult(
            columns=last.columns,
            rows=[[_json_safe(value) for value in row] for row in last.rows[:bounded]],
            operation=statements[0].kind if len(statements) == 1 else "script",
            duration_ms=round((self._clock.monotonic() - started) * 1000, 2),
            affected_rows=affected,
            truncated=len(last.rows) > bounded,
            statements=len(statements),
            tables=tables_out,
            last_operation=statements[-1].kind,
        )

    # steps --------------------------------------------------------------
    def _parse_tables(self, tables: Mapping[str, Any]) -> list[TableSpec]:
        try:
            size = len(json.dumps(tables, separators=(",", ":"), default=str))
        except (TypeError, ValueError) as exc:
            raise QueryFailed("SQL sandbox tables must be JSON data") from exc
        if size > self._limits.max_payload_bytes:
            raise QueryFailed("SQL sandbox data is too large")
        try:
            return self._tables.parse_all(tables)
        except ValueError as exc:
            raise QueryFailed(str(exc)) from exc

    @staticmethod
    def _views(aliases: Mapping[str, str], tables: Mapping[str, Any], specs: list[TableSpec]) -> dict[str, str]:
        name_of = {key: spec.name for key, spec in zip(tables, specs, strict=False)}
        taken = {spec.name.lower() for spec in specs}
        views: dict[str, str] = {}
        for alias, target in aliases.items():
            if target not in name_of:
                raise QueryFailed(f"Alias {alias!r} points at unknown table {target!r}")
            view = safe_name(alias)
            if view.lower() not in taken:
                views[view] = name_of[target]
                taken.add(view.lower())
        return views

    def _open(self, specs: list[TableSpec], views: dict[str, str]) -> SqlSandbox:
        try:
            return self._sandboxes.open(specs, views)
        except SandboxFailed as exc:
            raise QueryFailed(f"Could not load the tables: {exc}") from exc

    def _execute(self, sandbox: SqlSandbox, plan: list[tuple[ValidatedStatement, str]],
                 limit: int) -> tuple[StatementOutcome, int]:
        affected = 0
        last = StatementOutcome(columns=[], rows=[])
        for index, (item, sql) in enumerate(plan):
            fetch = limit + 1 if index == len(plan) - 1 else 0
            progress.report(0.5 + 0.35 * index / len(plan),
                            "Running the query" if len(plan) == 1 else f"Running statement {index + 1}/{len(plan)}",
                            item.kind.upper(), "run")
            try:
                last = sandbox.execute(sql, fetch=fetch)
            except SandboxTimedOut as exc:
                raise QueryFailed(f"The query took too long (over {self._timeout:g} s) and was stopped",
                                  details={"reason": "timeout", "statement": item.statement.number}) from exc
            except SandboxFailed as exc:
                prefix = f"Statement {item.statement.number}: " if len(plan) > 1 else ""
                raise QueryFailed(f"{prefix}{exc}", details={"statement": item.statement.number}) from exc
            if item.mutates_rows:
                if last.changes > self._limits.max_mutation_rows:
                    raise QueryFailed(f"A single statement may change at most {self._limits.max_mutation_rows} rows",
                                      details={"statement": item.statement.number})
                affected += last.changes
        return last, affected

    @staticmethod
    def _snapshot(sandbox: SqlSandbox) -> dict[str, Any]:
        try:
            return sandbox.snapshot()
        except SandboxFailed as exc:
            raise QueryFailed(str(exc)) from exc


def _count(number: int, noun: str) -> str:
    return f"{number:,} {noun}{'' if number == 1 else 's'}"


def _json_safe(value: Any) -> Any:
    if isinstance(value, bytes):
        return value.hex()
    if isinstance(value, float) and not math.isfinite(value):
        return "NaN" if math.isnan(value) else ("Infinity" if value > 0 else "-Infinity")
    return value
