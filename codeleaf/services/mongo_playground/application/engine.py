"""The mongo query engine: parse -> check -> run in a private sandbox -> JSON-safe result.

Implements ``contracts.query_engines.MongoQueryEngine``; the playground API,
exams and grading all run queries through it.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Sequence

from codeleaf.common.clock import Clock
from codeleaf.contracts.query_engines import MongoQueryResult, QueryFailed
from codeleaf.services.mongo_playground.application.interpreter import QueryInterpreter
from codeleaf.services.mongo_playground.application.ports import ExecutionTimedOut, QueryExecutor, SandboxFactory
from codeleaf.services.mongo_playground.domain.ast import ParsedQuery
from codeleaf.services.mongo_playground.domain.formatter import CanonicalFormatter
from codeleaf.services.mongo_playground.domain.parser import QueryParser
from codeleaf.services.mongo_playground.domain.policies import PolicyChain
from codeleaf.services.mongo_playground.domain.values import ExtendedJsonEncoder, JsonSafeEncoder


@dataclass(frozen=True)
class EngineLimits:
    max_query_chars: int = 100_000
    max_limit: int = 1000
    timeout_seconds: float = 5.0


class MongoPlaygroundEngine:
    def __init__(self, *, parser: QueryParser, policies: PolicyChain, interpreter: QueryInterpreter,
                 sandboxes: SandboxFactory, executor: QueryExecutor, clock: Clock,
                 limits: EngineLimits | None = None, formatter: CanonicalFormatter | None = None,
                 encoder: JsonSafeEncoder | None = None) -> None:
        self._parser = parser
        self._policies = policies
        self._interpreter = interpreter
        self._sandboxes = sandboxes
        self._executor = executor
        self._clock = clock
        self._limits = limits or EngineLimits()
        self._formatter = formatter or CanonicalFormatter()
        self._encoder = encoder or JsonSafeEncoder()

    def parse(self, query: str) -> ParsedQuery:
        """Parse and fully validate a query without running it."""
        if not isinstance(query, str) or not query.strip():
            raise QueryFailed("The query is empty")
        if len(query) > self._limits.max_query_chars:
            raise QueryFailed(f"The query is too long (at most {self._limits.max_query_chars:,} characters)")
        parsed = self._parser.parse(query)
        self._policies.check(parsed)
        self._interpreter.plan(parsed)
        return parsed

    def run(self, query: str, collections: Mapping[str, Sequence[Mapping[str, Any]]], *,
            limit: int = 100) -> MongoQueryResult:
        return self.run_parsed(self.parse(query), collections, limit=limit)

    def run_parsed(self, parsed: ParsedQuery, collections: Mapping[str, Sequence[Mapping[str, Any]]], *,
                   limit: int = 100, extended_json: bool = False) -> MongoQueryResult:
        """``extended_json``: documents as relaxed Extended JSON (``{"$oid": ...}``) instead of plain strings."""
        bounded = max(1, min(int(limit), self._limits.max_limit))
        started = self._clock.monotonic()

        def work():
            return self._interpreter.execute(parsed, self._sandboxes.create(collections), bounded)

        try:
            outcome = self._executor.submit(work, timeout=self._limits.timeout_seconds)
        except ExecutionTimedOut as exc:
            raise QueryFailed(f"The query took too long (over {self._limits.timeout_seconds:g} s) and was stopped. "
                              "Narrow the filter or add a limit.", details={"reason": "timeout"}) from exc
        return MongoQueryResult(
            documents=(ExtendedJsonEncoder() if extended_json else self._encoder).encode_many(outcome.documents),
            operation=outcome.operation,
            collection=parsed.collection,
            duration_ms=round((self._clock.monotonic() - started) * 1000, 2),
            truncated=outcome.truncated,
            translated=self._formatter.format(parsed),
        )
