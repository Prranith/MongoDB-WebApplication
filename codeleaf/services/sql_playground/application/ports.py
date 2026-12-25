"""What the SQL engine needs from the database technology and the host."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, ContextManager, Mapping, Protocol, Sequence

from codeleaf.services.sql_playground.domain.tables import TableSpec


@dataclass(frozen=True)
class StatementOutcome:
    columns: list[str]
    rows: list[tuple[Any, ...]]
    changes: int = 0


class SandboxFailed(Exception):
    """The database rejected a statement or the data; ``str()`` is safe to show."""


class SandboxTimedOut(Exception):
    """The script ran past its time budget and was interrupted."""


class SqlSandbox(Protocol):
    def execute(self, sql: str, *, fetch: int) -> StatementOutcome:
        """Run one statement; return up to ``fetch`` result rows."""

    def snapshot(self) -> dict[str, Any]:
        """Every table as ``{schema, rows, indexes, foreignKeys}``; enforces sandbox limits."""

    def close(self) -> None: ...


class SqlSandboxFactory(Protocol):
    def open(self, tables: Sequence[TableSpec], aliases: Mapping[str, str]) -> SqlSandbox:
        """A fresh private database holding ``tables``; ``aliases`` maps view names onto tables."""


class ExecutionGate(Protocol):
    def slot(self) -> ContextManager[None]:
        """Hold one of the bounded execution slots; raises ``ServiceUnavailable`` if none frees up."""
