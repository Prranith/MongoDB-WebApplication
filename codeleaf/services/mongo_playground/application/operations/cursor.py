"""Chained cursor calls: ``.sort()``, ``.limit()``, ``.skip()``, ``.project()``, ``.count()``..."""

from __future__ import annotations

import dataclasses
import difflib
import math
from abc import ABC, abstractmethod
from typing import ClassVar, Iterable

from codeleaf.services.mongo_playground.application.operations.base import CursorPlan
from codeleaf.services.mongo_playground.domain.ast import MethodCall, ParsedQuery
from codeleaf.services.mongo_playground.domain.errors import query_error


class CursorModifier(ABC):
    names: ClassVar[tuple[str, ...]]

    @abstractmethod
    def apply(self, plan: CursorPlan, call: MethodCall, query: ParsedQuery) -> CursorPlan: ...

    @staticmethod
    def _one_arg(call: MethodCall, query: ParsedQuery):
        if len(call.args) != 1:
            raise query_error(f"{call.name}() takes exactly one argument", query.source, call.position)
        return call.args[0]

    @staticmethod
    def _whole_number(call: MethodCall, query: ParsedQuery, value) -> int:
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) \
                or int(value) != value:
            raise query_error(f"{call.name}() needs a whole number", query.source, call.position)
        return int(value)


class SortModifier(CursorModifier):
    names = ("sort",)

    def apply(self, plan: CursorPlan, call: MethodCall, query: ParsedQuery) -> CursorPlan:
        spec = self._one_arg(call, query)
        if not isinstance(spec, dict) or not spec:
            raise query_error("sort() needs an object such as { amount: -1 }", query.source, call.position)
        pairs = []
        for key, direction in spec.items():
            if isinstance(direction, bool) or direction not in (1, -1):
                raise query_error(f"Sort direction for '{key}' must be 1 or -1", query.source, call.position)
            pairs.append((key, int(direction)))
        return dataclasses.replace(plan, sort=tuple(pairs))


class LimitModifier(CursorModifier):
    names = ("limit",)

    def apply(self, plan: CursorPlan, call: MethodCall, query: ParsedQuery) -> CursorPlan:
        # As in the shell, a negative limit means "this many" and 0 means "no limit".
        return dataclasses.replace(plan, limit=abs(self._whole_number(call, query, self._one_arg(call, query))))


class SkipModifier(CursorModifier):
    names = ("skip",)

    def apply(self, plan: CursorPlan, call: MethodCall, query: ParsedQuery) -> CursorPlan:
        count = self._whole_number(call, query, self._one_arg(call, query))
        if count < 0:
            raise query_error("skip() needs a number of 0 or more", query.source, call.position)
        return dataclasses.replace(plan, skip=count)


class ProjectionModifier(CursorModifier):
    names = ("project", "projection")

    def apply(self, plan: CursorPlan, call: MethodCall, query: ParsedQuery) -> CursorPlan:
        projection = self._one_arg(call, query)
        if not isinstance(projection, dict):
            raise query_error(f"{call.name}() needs an object such as {{ name: 1 }}", query.source, call.position)
        return dataclasses.replace(plan, projection=dict(projection))


class CountModifier(CursorModifier):
    names = ("count", "size", "itcount")

    def apply(self, plan: CursorPlan, call: MethodCall, query: ParsedQuery) -> CursorPlan:
        if len(call.args) > 1 or (call.args and not isinstance(call.args[0], bool)):
            raise query_error(f"{call.name}() takes no arguments", query.source, call.position)
        return dataclasses.replace(plan, terminal="count")


class DisplayModifier(CursorModifier):
    """Calls that only change how the shell prints results."""

    names = ("toArray", "pretty")

    def apply(self, plan: CursorPlan, call: MethodCall, query: ParsedQuery) -> CursorPlan:
        if call.args:
            raise query_error(f"{call.name}() takes no arguments", query.source, call.position)
        return plan


_FUNCTION_TAKING = {"map", "forEach", "filter", "reduce", "every", "some"}


class CursorModifierRegistry:
    def __init__(self, modifiers: Iterable[CursorModifier] = ()) -> None:
        self._by_name: dict[str, CursorModifier] = {}
        for modifier in modifiers:
            self.register(modifier)

    @classmethod
    def default(cls) -> "CursorModifierRegistry":
        return cls([SortModifier(), LimitModifier(), SkipModifier(), ProjectionModifier(), CountModifier(),
                    DisplayModifier()])

    def register(self, modifier: CursorModifier) -> None:
        for name in modifier.names:
            self._by_name[name] = modifier

    def apply_all(self, calls: tuple[MethodCall, ...], allowed: frozenset[str], method: str,
                  query: ParsedQuery) -> CursorPlan:
        plan = CursorPlan()
        for call in calls:
            if plan.terminal is not None:
                raise query_error("count() must be the last call", query.source, call.position)
            plan = self._modifier(call, allowed, method, query).apply(plan, call, query)
        return plan

    def _modifier(self, call: MethodCall, allowed: frozenset[str], method: str, query: ParsedQuery) -> CursorModifier:
        if call.name in _FUNCTION_TAKING:
            raise query_error(f".{call.name}() is not supported because it needs a JavaScript function; use an "
                              "aggregation pipeline ($project, $addFields, $group) instead", query.source,
                              call.position)
        modifier = self._by_name.get(call.name)
        if modifier is None or call.name not in allowed:
            if not allowed:
                message = f"{method}() does not return a cursor, so .{call.name}() cannot follow it"
            else:
                hint = difflib.get_close_matches(call.name, sorted(allowed), n=1)
                message = (f".{call.name}() is not supported after {method}()"
                           + (f"; did you mean .{hint[0]}()?" if hint else
                              f" (supported: {', '.join(sorted(allowed))})"))
            raise query_error(message, query.source, call.position)
        return modifier
