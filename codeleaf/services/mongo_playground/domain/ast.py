"""The parsed form of a mongo-shell query.

Argument values are plain data: dict, list, str, int, float, bool, None and
BSON value types (datetime, ObjectId, Regex, Int64, Decimal128). There are no
functions or variables in the tree, so interpreting it can never run user code.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Iterator

_COLLECTION_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]{0,119}$")


def is_valid_collection_name(name: str) -> bool:
    return bool(_COLLECTION_NAME.match(name)) and not name.startswith("system.") and ".." not in name


@dataclass(frozen=True)
class MethodCall:
    name: str
    args: tuple[Any, ...]
    position: int


@dataclass(frozen=True)
class ParsedQuery:
    source: str
    collection: str
    method: MethodCall
    modifiers: tuple[MethodCall, ...] = ()

    @property
    def calls(self) -> tuple[MethodCall, ...]:
        return (self.method, *self.modifiers)

    def referenced_collections(self) -> tuple[str, ...]:
        """The target collection plus any named by $lookup, $graphLookup or $unionWith."""
        names = [self.collection]
        for call in self.calls:
            for value in call.args:
                names.extend(_pipeline_sources(value))
        return tuple(dict.fromkeys(n for n in names if is_valid_collection_name(n)))


def walk_values(value: Any) -> Iterator[tuple[str | None, Any]]:
    """Every (key, value) pair in a nested value, in document order (depth-first).

    List items have key None. Iterative, so deep nesting cannot overflow the stack.
    """
    stack: list[tuple[str | None, Any]] = [(None, value)]
    while stack:
        key, current = stack.pop()
        yield key, current
        if isinstance(current, dict):
            stack.extend(reversed(list(current.items())))
        elif isinstance(current, list):
            stack.extend((None, item) for item in reversed(current))


def _pipeline_sources(value: Any) -> Iterator[str]:
    for key, current in walk_values(value):
        if key in ("$lookup", "$graphLookup") and isinstance(current, dict) and isinstance(current.get("from"), str):
            yield current["from"]
        elif key == "$unionWith":
            if isinstance(current, str):
                yield current
            elif isinstance(current, dict) and isinstance(current.get("coll"), str):
                yield current["coll"]
