"""Test doubles for the contracts grading depends on."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any

from codeleaf.contracts.execution import CaseResult, CaseStatus, ExecutionRequest, Language
from codeleaf.contracts.query_engines import MongoQueryResult, QueryFailed, SqlQueryResult


def ok(stdout: str, duration_ms: int = 5) -> CaseResult:
    return CaseResult(status=CaseStatus.OK, stdout=stdout, exit_code=0, duration_ms=duration_ms)


class FakeExecutor:
    """Returns scripted results (a list, or a function of the request) and records every request."""

    def __init__(self, results: Sequence[CaseResult] | Callable[[ExecutionRequest], list[CaseResult]] = ()) -> None:
        self.results = results
        self.requests: list[ExecutionRequest] = []

    def execute(self, request: ExecutionRequest) -> list[CaseResult]:
        self.requests.append(request)
        if callable(self.results):
            return self.results(request)
        return list(self.results)

    def languages(self) -> tuple[Language, ...]:
        return tuple(Language)

    def prewarm(self, languages: Iterable[Language] = ()) -> None:
        return None

    def wait_ready(self, languages: Iterable[Language], timeout: float) -> list[Language]:
        return list(languages)


class FakeMongoEngine:
    def __init__(self, documents: list[Any] | None = None, error: str = "") -> None:
        self.documents = documents or []
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def run(self, query: str, collections: Mapping[str, Sequence[Mapping[str, Any]]], *,
            limit: int = 100) -> MongoQueryResult:
        self.calls.append({"query": query, "collections": dict(collections), "limit": limit})
        if self.error:
            raise QueryFailed(self.error)
        return MongoQueryResult(documents=self.documents[:limit], operation="find", collection="c", duration_ms=3.0,
                                truncated=len(self.documents) > limit)


class FakeSqlEngine:
    def __init__(self, columns: list[str] | None = None, rows: list[list[Any]] | None = None, error: str = "") -> None:
        self.columns = columns or []
        self.rows = rows or []
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def run(self, script: str, tables: Mapping[str, Sequence[Mapping[str, Any]]], *, limit: int = 500,
            aliases: Mapping[str, str] | None = None) -> SqlQueryResult:
        self.calls.append({"script": script, "tables": dict(tables), "limit": limit, "aliases": dict(aliases or {})})
        if self.error:
            raise QueryFailed(self.error)
        return SqlQueryResult(columns=self.columns, rows=self.rows[:limit], operation="select", duration_ms=2.0)
