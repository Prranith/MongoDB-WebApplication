from __future__ import annotations

from typing import Any

from pydantic import Field

from codeleaf.common.http.schema import ApiModel
from codeleaf.contracts.query_engines import SqlQueryResult
from codeleaf.services.sql_playground.domain.model import TableSummary

MAX_QUERY_CHARS = 100_000


class SqlQueryIn(ApiModel):
    model_config = ApiModel.model_config | {"str_strip_whitespace": False}

    query: str = Field(min_length=1, max_length=MAX_QUERY_CHARS)
    limit: int = Field(default=500, ge=1, le=1000)
    tables: dict[str, list[Any] | dict[str, Any]] | None = Field(
        default=None, description="The sandbox state: per table a list of row objects, or a snapshot "
                                  "{schema, rows, indexes, foreignKeys} from a previous result. "
                                  "Omit to start from the practice datasets.")


class SqlQueryOut(ApiModel):
    columns: list[str]
    rows: list[list[Any]]
    row_count: int
    affected_rows: int
    operation: str
    statements: int
    duration_ms: float
    truncated: bool
    tables: dict[str, Any] | None
    last_operation: str = ""

    @classmethod
    def of(cls, result: SqlQueryResult) -> "SqlQueryOut":
        return cls(columns=result.columns, rows=result.rows, row_count=len(result.rows),
                   affected_rows=result.affected_rows, operation=result.operation, statements=result.statements,
                   duration_ms=result.duration_ms, truncated=result.truncated, tables=result.tables,
                   last_operation=result.last_operation)


class ColumnOut(ApiModel):
    name: str
    type: str


class TableOut(ApiModel):
    name: str
    row_count: int
    columns: list[ColumnOut]

    @classmethod
    def of(cls, summary: TableSummary) -> "TableOut":
        return cls(name=summary.name, row_count=summary.row_count,
                   columns=[ColumnOut(name=c.name, type=c.type) for c in summary.columns])
