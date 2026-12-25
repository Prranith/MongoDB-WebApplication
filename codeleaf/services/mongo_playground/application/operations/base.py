"""Building blocks shared by every operation strategy."""

from __future__ import annotations

import copy
import itertools
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Callable, ClassVar, Iterable

from codeleaf.services.mongo_playground.application.ports import SandboxCollection
from codeleaf.services.mongo_playground.domain.ast import MethodCall, ParsedQuery
from codeleaf.services.mongo_playground.domain.errors import query_error

_KINDS: dict[str, tuple[str, Callable[[Any], bool]]] = {
    "object": ("an object", lambda v: isinstance(v, dict)),
    "array": ("an array", lambda v: isinstance(v, list)),
    "string": ("a string", lambda v: isinstance(v, str)),
    "number": ("a number", lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)),
    "boolean": ("true or false", lambda v: isinstance(v, bool)),
    "update": ("an update document or pipeline", lambda v: isinstance(v, (dict, list))),
}


@dataclass(frozen=True)
class Param:
    name: str
    kind: str
    required: bool = False


@dataclass(frozen=True)
class Signature:
    params: tuple[Param, ...] = ()
    options: frozenset[str] = frozenset()   # allowed keys of an "options" object parameter

    def bind(self, query: ParsedQuery, call: MethodCall) -> dict[str, Any]:
        """Check arity and argument types; return deep copies keyed by parameter name."""
        if len(call.args) > len(self.params):
            raise query_error(f"{call.name}() takes at most {len(self.params)} argument(s)", query.source,
                              call.position)
        bound: dict[str, Any] = {}
        for index, param in enumerate(self.params):
            value = call.args[index] if index < len(call.args) else None
            description, matches = _KINDS[param.kind]
            if value is None:
                if param.required:
                    raise query_error(f"{call.name}() needs {param.name} ({description})", query.source,
                                      call.position)
                continue
            if not matches(value):
                raise query_error(f"{call.name}() expects {param.name} to be {description}", query.source,
                                  call.position)
            bound[param.name] = copy.deepcopy(value)
        unknown = sorted(set(bound.get("options", {})) - self.options) if "options" in bound else []
        if unknown:
            allowed = ", ".join(sorted(self.options)) or "none"
            raise query_error(f"Unknown option '{unknown[0]}' for {call.name}() (allowed: {allowed})",
                              query.source, call.position)
        return bound


@dataclass(frozen=True)
class CursorPlan:
    """What chained cursor calls (``.sort().skip().limit()``...) asked for."""

    sort: tuple[tuple[str, int], ...] | None = None
    skip: int = 0
    limit: int = 0
    projection: dict[str, Any] | None = None
    terminal: str | None = None   # "count" ends the chain with a number


@dataclass(frozen=True)
class OperationOutcome:
    operation: str
    documents: list[Any] = field(default_factory=list)
    truncated: bool = False


@dataclass(frozen=True)
class ExecutionContext:
    query: ParsedQuery
    collection: SandboxCollection
    limit: int

    def fail(self, message: str):
        return query_error(message, self.query.source, self.query.method.position)


def take(items: Iterable[Any], limit: int) -> tuple[list[Any], bool]:
    """At most ``limit`` items, read lazily, and whether more were available."""
    head = list(itertools.islice(iter(items), limit + 1))
    return head[:limit], len(head) > limit


def sort_spec(ctx: ExecutionContext, value: Any) -> list[tuple[str, int]]:
    if not isinstance(value, dict) or not value:
        raise ctx.fail("sort needs an object such as { amount: -1 }")
    spec: list[tuple[str, int]] = []
    for key, direction in value.items():
        if isinstance(direction, bool) or direction not in (1, -1):
            raise ctx.fail(f"Sort direction for '{key}' must be 1 or -1")
        spec.append((key, int(direction)))
    return spec


def write_summary(**fields: Any) -> list[dict[str, Any]]:
    return [{"acknowledged": True, **fields}]


class Operation(ABC):
    """One allow-listed collection method (Strategy)."""

    name: ClassVar[str]
    signature: ClassVar[Signature] = Signature()
    cursor_modifiers: ClassVar[frozenset[str]] = frozenset()

    @abstractmethod
    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome: ...
