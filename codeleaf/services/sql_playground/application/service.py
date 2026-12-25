"""SQL playground use cases: run a script over the user's tables (or the practice data) and list tables."""

from __future__ import annotations

import threading
from typing import Any, Mapping

from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.contracts.query_engines import SqlQueryResult
from codeleaf.services.sql_playground.application.engine import SqlPlaygroundEngine
from codeleaf.services.sql_playground.domain.model import ColumnSummary, TableSummary
from codeleaf.services.sql_playground.domain.tables import TableInputParser


class SqlPlaygroundService:
    def __init__(self, *, catalog: DatasetCatalog, engine: SqlPlaygroundEngine, tables: TableInputParser) -> None:
        self._catalog = catalog
        self._engine = engine
        self._parser = tables
        self._summaries: tuple[TableSummary, ...] | None = None
        self._lock = threading.Lock()

    def run_query(self, query: str, *, limit: int, tables: Mapping[str, Any] | None = None) -> SqlQueryResult:
        """Runs over the browser's tables when sent, else over fresh practice tables.

        The result always carries the resulting tables so the browser can keep
        its sandbox state between runs.
        """
        source = tables if tables is not None else self.default_tables()
        return self._engine.run(query, source, limit=limit, snapshot=True)

    def default_tables(self) -> dict[str, list[dict[str, Any]]]:
        return {info.name: self._catalog.documents(info.name) for info in self._catalog.list()}

    def tables(self) -> list[TableSummary]:
        if self._summaries is None:
            with self._lock:
                if self._summaries is None:
                    specs = self._parser.parse_all(self.default_tables())
                    self._summaries = tuple(
                        TableSummary(name=spec.name, row_count=len(spec.rows),
                                     columns=tuple(ColumnSummary(c.name, c.type) for c in spec.columns))
                        for spec in specs)
        return list(self._summaries)
