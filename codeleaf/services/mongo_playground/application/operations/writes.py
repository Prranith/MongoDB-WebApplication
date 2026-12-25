"""Write operations. They only ever touch the caller's private sandbox."""

from __future__ import annotations

from abc import abstractmethod
from typing import Any

from codeleaf.services.mongo_playground.application.operations.base import (
    CursorPlan,
    ExecutionContext,
    Operation,
    OperationOutcome,
    Param,
    Signature,
    sort_spec,
    write_summary,
)
from codeleaf.services.mongo_playground.application.ports import CollectionWriter

_FILTER_REQUIRED = Param("filter", "object", required=True)
_UPDATE_OPTIONS = frozenset({"upsert", "arrayFilters", "collation", "hint", "comment", "let"})
_FIND_AND_MODIFY_OPTIONS = frozenset({"projection", "sort", "upsert", "returnDocument", "returnNewDocument",
                                      "arrayFilters", "collation", "comment", "maxTimeMS"})


def _require_operators(ctx: ExecutionContext, update: Any, method: str) -> None:
    if isinstance(update, list):
        return  # an aggregation-pipeline update
    if not update or not all(str(key).startswith("$") for key in update):
        raise ctx.fail(f"{method}() needs update operators such as {{ $set: {{ ... }} }}; "
                       "use replaceOne() to replace a whole document")


def _require_replacement(ctx: ExecutionContext, replacement: dict, method: str) -> None:
    if any(str(key).startswith("$") for key in replacement):
        raise ctx.fail(f"{method}() needs a plain document, not update operators; use updateOne() for $set")


def _update_kwargs(options: dict[str, Any]) -> dict[str, Any]:
    kwargs: dict[str, Any] = {}
    if "upsert" in options:
        kwargs["upsert"] = bool(options["upsert"])
    if "arrayFilters" in options:
        kwargs["array_filters"] = options["arrayFilters"]
    return kwargs


def _update_summary(result: Any) -> list[dict[str, Any]]:
    upserted = getattr(result, "upserted_id", None)
    return write_summary(matchedCount=result.matched_count, modifiedCount=result.modified_count,
                         upsertedCount=0 if upserted is None else 1, upsertedId=upserted)


class InsertOne(Operation):
    name = "insertOne"
    signature = Signature((Param("document", "object", required=True), Param("options", "object")),
                          options=frozenset({"writeConcern", "comment"}))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        result = ctx.collection.insert_one(args["document"])
        return OperationOutcome(self.name, write_summary(insertedId=result.inserted_id))


class InsertMany(Operation):
    name = "insertMany"
    signature = Signature((Param("documents", "array", required=True), Param("options", "object")),
                          options=frozenset({"ordered", "writeConcern", "comment"}))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        documents = args["documents"]
        if not documents or not all(isinstance(doc, dict) for doc in documents):
            raise ctx.fail("insertMany() needs a non-empty array of documents")
        ordered = bool(args.get("options", {}).get("ordered", True))
        result = ctx.collection.insert_many(documents, ordered=ordered)
        ids = list(result.inserted_ids)
        return OperationOutcome(self.name, write_summary(insertedCount=len(ids), insertedIds=ids))


class _Update(Operation):
    """Template Method: validation and summary are shared; each subclass calls
    its own ``CollectionWriter`` method in ``_apply``."""

    signature = Signature((_FILTER_REQUIRED, Param("update", "update", required=True), Param("options", "object")),
                          options=_UPDATE_OPTIONS)

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        _require_operators(ctx, args["update"], self.name)
        result = self._apply(ctx.collection, args["filter"], args["update"],
                             **_update_kwargs(args.get("options", {})))
        return OperationOutcome(self.name, _update_summary(result))

    @abstractmethod
    def _apply(self, collection: CollectionWriter, filter: Any, update: Any, **kwargs: Any) -> Any: ...


class UpdateOne(_Update):
    name = "updateOne"

    def _apply(self, collection: CollectionWriter, filter: Any, update: Any, **kwargs: Any) -> Any:
        return collection.update_one(filter, update, **kwargs)


class UpdateMany(_Update):
    name = "updateMany"

    def _apply(self, collection: CollectionWriter, filter: Any, update: Any, **kwargs: Any) -> Any:
        return collection.update_many(filter, update, **kwargs)


class ReplaceOne(Operation):
    name = "replaceOne"
    signature = Signature((_FILTER_REQUIRED, Param("replacement", "object", required=True),
                           Param("options", "object")), options=frozenset({"upsert", "collation", "hint", "comment"}))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        _require_replacement(ctx, args["replacement"], self.name)
        upsert = bool(args.get("options", {}).get("upsert", False))
        result = ctx.collection.replace_one(args["filter"], args["replacement"], upsert=upsert)
        return OperationOutcome(self.name, _update_summary(result))


class _Delete(Operation):
    """Template Method: each subclass calls its own ``CollectionWriter`` method in ``_apply``."""

    signature = Signature((_FILTER_REQUIRED, Param("options", "object")),
                          options=frozenset({"collation", "hint", "comment"}))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        result = self._apply(ctx.collection, args["filter"])
        return OperationOutcome(self.name, write_summary(deletedCount=result.deleted_count))

    @abstractmethod
    def _apply(self, collection: CollectionWriter, filter: Any) -> Any: ...


class DeleteOne(_Delete):
    name = "deleteOne"

    def _apply(self, collection: CollectionWriter, filter: Any) -> Any:
        return collection.delete_one(filter)


class DeleteMany(_Delete):
    name = "deleteMany"

    def _apply(self, collection: CollectionWriter, filter: Any) -> Any:
        return collection.delete_many(filter)


def _find_and_modify_kwargs(ctx: ExecutionContext, options: dict[str, Any], *, returns: bool) -> dict[str, Any]:
    kwargs: dict[str, Any] = {}
    if "projection" in options:
        kwargs["projection"] = options["projection"]
    if "sort" in options:
        kwargs["sort"] = sort_spec(ctx, options["sort"])
    if not returns:
        return kwargs
    if "upsert" in options:
        kwargs["upsert"] = bool(options["upsert"])
    if "arrayFilters" in options:
        kwargs["array_filters"] = options["arrayFilters"]
    after = options.get("returnDocument") == "after" or options.get("returnNewDocument") is True
    if options.get("returnDocument") not in (None, "before", "after"):
        raise ctx.fail("returnDocument must be \"before\" or \"after\"")
    kwargs["return_document"] = after  # the driver's ReturnDocument.AFTER/BEFORE are True/False
    return kwargs


def _one(document: Any) -> list[Any]:
    return [] if document is None else [document]


class FindOneAndUpdate(Operation):
    name = "findOneAndUpdate"
    signature = Signature((_FILTER_REQUIRED, Param("update", "update", required=True), Param("options", "object")),
                          options=_FIND_AND_MODIFY_OPTIONS)

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        _require_operators(ctx, args["update"], self.name)
        kwargs = _find_and_modify_kwargs(ctx, args.get("options", {}), returns=True)
        return OperationOutcome(self.name, _one(ctx.collection.find_one_and_update(args["filter"], args["update"],
                                                                                   **kwargs)))


class FindOneAndReplace(Operation):
    name = "findOneAndReplace"
    signature = Signature((_FILTER_REQUIRED, Param("replacement", "object", required=True),
                           Param("options", "object")), options=_FIND_AND_MODIFY_OPTIONS - {"arrayFilters"})

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        _require_replacement(ctx, args["replacement"], self.name)
        kwargs = _find_and_modify_kwargs(ctx, args.get("options", {}), returns=True)
        return OperationOutcome(self.name, _one(ctx.collection.find_one_and_replace(
            args["filter"], args["replacement"], **kwargs)))


class FindOneAndDelete(Operation):
    name = "findOneAndDelete"
    signature = Signature((_FILTER_REQUIRED, Param("options", "object")),
                          options=frozenset({"projection", "sort", "collation", "comment", "maxTimeMS"}))

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        kwargs = _find_and_modify_kwargs(ctx, args.get("options", {}), returns=False)
        return OperationOutcome(self.name, _one(ctx.collection.find_one_and_delete(args["filter"], **kwargs)))


class Drop(Operation):
    name = "drop"

    def execute(self, ctx: ExecutionContext, args: dict[str, Any], plan: CursorPlan) -> OperationOutcome:
        ctx.collection.drop()
        return OperationOutcome(self.name, write_summary(dropped=ctx.query.collection))


WRITE_OPERATIONS: tuple[type[Operation], ...] = (InsertOne, InsertMany, UpdateOne, UpdateMany, ReplaceOne, DeleteOne,
                                                 DeleteMany, FindOneAndUpdate, FindOneAndReplace, FindOneAndDelete,
                                                 Drop)
