from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ColumnSummary:
    name: str
    type: str


@dataclass(frozen=True)
class TableSummary:
    name: str
    row_count: int
    columns: tuple[ColumnSummary, ...]
