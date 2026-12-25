"""Query engines that run user queries over caller-supplied data.

Engines never touch shared state: every call runs over a private copy of the
collections/tables it is given, so one user's ``deleteMany`` cannot affect
anyone else. Provided by ``services.mongo_playground`` and
``services.sql_playground``; used by their own APIs and by exams/grading.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Protocol, Sequence

from codeleaf.common.errors import AppError


#: The rate-limit rule both playgrounds' query routes draw from: Mongo and SQL
#: queries share one budget, as the original workspace did.
PLAYGROUND_QUERY_RULE = "playground.query"


class QueryFailed(AppError):
    """The query is invalid, forbidden, or failed while running."""

    status = 400
    code = "QUERY_FAILED"


@dataclass(frozen=True)
class MongoQueryResult:
    documents: list[Any]          # JSON-safe (ObjectId/datetime rendered as strings)
    operation: str                # "find", "aggregate", "insertOne", ...
    collection: str
    duration_ms: float
    truncated: bool = False
    translated: str = ""          # canonical form of the parsed query, for display


class MongoQueryEngine(Protocol):
    def run(self, query: str, collections: Mapping[str, Sequence[Mapping[str, Any]]], *,
            limit: int = 100) -> MongoQueryResult:
        """Run one mongo-shell query (``db.orders.find({...}).sort(...)``)."""


@dataclass(frozen=True)
class SqlQueryResult:
    columns: list[str]
    rows: list[list[Any]]
    operation: str                # "select", "insert", ..., or "script"
    duration_ms: float
    affected_rows: int = 0
    truncated: bool = False
    statements: int = 1
    tables: dict[str, Any] | None = field(default=None)  # resulting table snapshots, when requested
    last_operation: str = ""      # the kind of the script's last statement ("" when unknown)


class SqlQueryEngine(Protocol):
    def run(self, script: str, tables: Mapping[str, Sequence[Mapping[str, Any]]], *, limit: int = 500,
            aliases: Mapping[str, str] | None = None) -> SqlQueryResult:
        """Run a (MySQL-flavoured) SQL script over in-memory tables built from rows.

        ``aliases`` maps extra table names onto entries of ``tables``.
        """
