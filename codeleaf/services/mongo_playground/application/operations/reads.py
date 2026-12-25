"""Read operations: find, findOne, aggregate, counts, distinct."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

from codeleaf.services.mongo_playground.application.operations.base import (
    CursorPlan,
    ExecutionContext,
    Operation,
    OperationOutcome,
    Param,
    Signature,
    sort_spec,
    take,
)

_FILTER = Param("filter", "object")
_CURSOR_CALLS = frozenset({"sort", "limit", "skip", "project", "projection", "count", "size", "itcount", "toArray",
                           "pretty"})


class Find(Operation):
    name = "find"
    signature = Signature((_FILTER, Param("projection", "object"), Param("options", "object")),
                          options=frozenset({"sort", "skip", "limit", "projection"}))
    cursor_modifiers = _CURSOR_CALLS

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        query_filter = args.get("filter", {})
        plan = self._with_options(ctx, plan, args)
        if plan.terminal == "count":
            return OperationOutcome("count", [ctx.collection.count_documents(query_filter)])
        cursor = ctx.collection.find(query_filter, plan.projection)
        if plan.sort:
            cursor = cursor.sort(list(plan.sort))
        if plan.skip:
            cursor = cursor.skip(plan.skip)
        if plan.limit:
            cursor = cursor.limit(plan.limit)
        documents, truncated = take(cursor, ctx.limit)
        return OperationOutcome(self.name, documents, truncated)

    @staticmethod
    def _with_options(ctx: ExecutionContext, plan: CursorPlan, args: dict[str, Any]) -> CursorPlan:
        """find(filter, projection, { sort, skip, limit }); chained calls win."""
        options = args.get("options", {})
        projection = plan.projection if plan.projection is not None else args.get("projection",
                                                                                   options.get("projection"))
        sort = plan.sort if plan.sort is not None else (
            tuple(sort_spec(ctx, options["sort"])) if "sort" in options else None)
        return dataclasses.replace(plan, projection=projection, sort=sort,
                                   skip=plan.skip or _whole(ctx, options.get("skip", 0), "skip"),
                                   limit=plan.limit or abs(_whole(ctx, options.get("limit", 0), "limit")))


class FindOne(Operation):
    name = "findOne"
    signature = Signature((_FILTER, Param("projection", "object")))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        document = ctx.collection.find_one(args.get("filter", {}), args.get("projection"))
        return OperationOutcome(self.name, [] if document is None else [document])


class Aggregate(Operation):
    name = "aggregate"
    signature = Signature((Param("pipeline", "array", required=True), Param("options", "object")),
                          options=frozenset({"allowDiskUse", "maxTimeMS", "comment", "let", "collation", "hint",
                                             "batchSize"}))
    cursor_modifiers = frozenset({"toArray", "pretty"})

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        pipeline = args["pipeline"]
        for index, stage in enumerate(pipeline):
            if not isinstance(stage, dict) or len(stage) != 1 or not str(next(iter(stage))).startswith("$"):
                raise ctx.fail(f"Pipeline stage {index + 1} must be an object with exactly one $stage, "
                               "such as { $match: { ... } }")
        documents, truncated = take(ctx.collection.aggregate(pipeline), ctx.limit)
        return OperationOutcome(self.name, documents, truncated)


class CountDocuments(Operation):
    name = "countDocuments"
    signature = Signature((_FILTER, Param("options", "object")), options=frozenset({"skip", "limit"}))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        options = {key: _whole(ctx, value, key) for key, value in args.get("options", {}).items()}
        return OperationOutcome(self.name, [ctx.collection.count_documents(args.get("filter", {}), **options)])


class EstimatedDocumentCount(Operation):
    name = "estimatedDocumentCount"
    signature = Signature((Param("options", "object"),), options=frozenset({"maxTimeMS"}))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        return OperationOutcome(self.name, [ctx.collection.estimated_document_count()])


class Count(Operation):
    """The legacy ``count(filter)``, kept because tutorials still use it."""

    name = "count"
    signature = Signature((_FILTER,))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        return OperationOutcome(self.name, [ctx.collection.count_documents(args.get("filter", {}))])


class Distinct(Operation):
    name = "distinct"
    signature = Signature((Param("field", "string", required=True), _FILTER))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        values = ctx.collection.distinct(args["field"], args.get("filter", {}))
        documents, truncated = take(values, ctx.limit)
        return OperationOutcome(self.name, documents, truncated)


def _whole(ctx: ExecutionContext, value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) \
            or int(value) != value:
        raise ctx.fail(f"{name} must be a whole number")
    if name == "skip" and value < 0:
        raise ctx.fail("skip must be 0 or more")
    return int(value)


READ_OPERATIONS: tuple[type[Operation], ...] = (Find, FindOne, Aggregate, CountDocuments, EstimatedDocumentCount,
                                                Count, Distinct)
