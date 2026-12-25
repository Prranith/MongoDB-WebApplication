"""Runs a parsed query against a sandbox by dispatching to allow-listed operations."""

from __future__ import annotations

from codeleaf.common.logging import get_logger
from codeleaf.contracts.query_engines import QueryFailed
from codeleaf.services.mongo_playground.application.operations.base import ExecutionContext, OperationOutcome
from codeleaf.services.mongo_playground.application.operations.cursor import CursorModifierRegistry
from codeleaf.services.mongo_playground.application.operations.registry import OperationRegistry
from codeleaf.services.mongo_playground.application.ports import SandboxDatabase
from codeleaf.services.mongo_playground.domain.ast import ParsedQuery
from codeleaf.services.mongo_playground.domain.errors import query_error

log = get_logger(__name__)

_MAX_MESSAGE = 400


class QueryInterpreter:
    def __init__(self, operations: OperationRegistry, modifiers: CursorModifierRegistry) -> None:
        self._operations = operations
        self._modifiers = modifiers

    def plan(self, query: ParsedQuery) -> None:
        """Validate method, arguments and chained calls without running anything."""
        operation = self._operations.resolve(query)
        operation.signature.bind(query, query.method)
        self._modifiers.apply_all(query.modifiers, operation.cursor_modifiers, query.method.name, query)

    def execute(self, query: ParsedQuery, database: SandboxDatabase, limit: int) -> OperationOutcome:
        operation = self._operations.resolve(query)
        args = operation.signature.bind(query, query.method)
        plan = self._modifiers.apply_all(query.modifiers, operation.cursor_modifiers, query.method.name, query)
        context = ExecutionContext(query=query, collection=database.collection(query.collection), limit=limit)
        try:
            return operation.execute(context, args, plan)
        except QueryFailed:
            raise
        except NotImplementedError as exc:
            raise self._fail(query, f"Not supported by the playground: {_short(exc)}") from exc
        except (*database.query_errors, TypeError, ValueError, KeyError) as exc:
            raise self._fail(query, _short(exc) or "The query failed") from exc
        except Exception as exc:  # noqa: BLE001 - never leak internals to the user
            log.warning("mongo_query_crashed", operation=query.method.name, error=type(exc).__name__)
            raise self._fail(query, "The query could not be run") from exc

    @staticmethod
    def _fail(query: ParsedQuery, message: str) -> QueryFailed:
        return query_error(message, query.source, query.method.position)


def _short(exc: BaseException) -> str:
    text = str(exc).strip().strip("'\"")
    return text if len(text) <= _MAX_MESSAGE else text[:_MAX_MESSAGE] + "..."
