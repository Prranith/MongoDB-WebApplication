"""The allow-list of collection methods (open/closed: register a new Operation)."""

from __future__ import annotations

import difflib
from typing import Iterable

from codeleaf.services.mongo_playground.application.operations.base import Operation
from codeleaf.services.mongo_playground.application.operations.reads import READ_OPERATIONS
from codeleaf.services.mongo_playground.application.operations.writes import WRITE_OPERATIONS
from codeleaf.services.mongo_playground.domain.ast import ParsedQuery
from codeleaf.services.mongo_playground.domain.errors import query_error


class OperationRegistry:
    def __init__(self, operations: Iterable[Operation] = ()) -> None:
        self._by_name: dict[str, Operation] = {}
        for operation in operations:
            self.register(operation)

    @classmethod
    def default(cls) -> "OperationRegistry":
        return cls(operation() for operation in (*READ_OPERATIONS, *WRITE_OPERATIONS))

    def register(self, operation: Operation) -> None:
        if operation.name in self._by_name:
            raise ValueError(f"Operation {operation.name!r} is already registered")
        self._by_name[operation.name] = operation

    def names(self) -> list[str]:
        return sorted(self._by_name)

    def resolve(self, query: ParsedQuery) -> Operation:
        name = query.method.name
        operation = self._by_name.get(name)
        if operation is None:
            hint = difflib.get_close_matches(name, self.names(), n=1)
            suggestion = f"; did you mean {hint[0]}()?" if hint else f". Supported: {', '.join(self.names())}"
            raise query_error(f"{name}() is not a supported collection method{suggestion}", query.source,
                              query.method.position)
        return operation
