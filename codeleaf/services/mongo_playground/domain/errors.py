"""Query errors that point at a position in the query text."""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.contracts.query_engines import QueryFailed


@dataclass(frozen=True)
class SourcePosition:
    offset: int
    line: int
    column: int

    @classmethod
    def locate(cls, source: str, offset: int) -> "SourcePosition":
        offset = max(0, min(offset, len(source)))
        line = source.count("\n", 0, offset) + 1
        column = offset - (source.rfind("\n", 0, offset) + 1) + 1
        return cls(offset, line, column)


def query_error(message: str, source: str, offset: int, **extra: object) -> QueryFailed:
    """A :class:`QueryFailed` whose message and details carry the line and column."""
    where = SourcePosition.locate(source, offset)
    return QueryFailed(f"{message} (line {where.line}, column {where.column})",
                       details={"position": where.offset, "line": where.line, "column": where.column, **extra})
