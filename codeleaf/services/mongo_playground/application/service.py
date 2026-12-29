"""Mongo playground use cases: browse the practice collections, run queries, list snippets."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from codeleaf.common import progress
from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.common.events import EventBus
from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.contracts.events import CollectionSchemaViewed, MongoQueryExecuted
from codeleaf.contracts.query_engines import MongoQueryResult, QueryFailed
from codeleaf.services.mongo_playground.application.engine import MongoPlaygroundEngine
from codeleaf.services.mongo_playground.application.ports import SnippetSource
from codeleaf.services.mongo_playground.domain.ast import ParsedQuery, is_valid_collection_name
from codeleaf.services.mongo_playground.domain.model import (
    CollectionSchema,
    CollectionSummary,
    CustomCollectionLimits,
)
from codeleaf.services.mongo_playground.domain.snippets import Snippet
from codeleaf.services.mongo_playground.domain.values import (
    ExtendedJsonEncoder,
    JsonSafeEncoder,
    SchemaInferrer,
    decode_extended_json,
)


class MongoPlaygroundService:
    def __init__(self, *, catalog: DatasetCatalog, engine: MongoPlaygroundEngine, events: EventBus,
                 snippets: SnippetSource, custom_limits: CustomCollectionLimits | None = None,
                 schema_sample_size: int = 100, schema: SchemaInferrer | None = None,
                 encoder: JsonSafeEncoder | None = None) -> None:
        self._catalog = catalog
        self._engine = engine
        self._events = events
        self._snippets = snippets
        self._custom_limits = custom_limits or CustomCollectionLimits()
        self._sample_size = schema_sample_size
        self._schema = schema or SchemaInferrer()
        self._encoder = encoder or JsonSafeEncoder()

    # Browsing the practice data -------------------------------------------
    def collections(self) -> list[CollectionSummary]:
        return [CollectionSummary(info.name, info.document_count) for info in self._catalog.list()]

    def schema(self, name: str) -> CollectionSchema:
        count = self._count_of(name)
        sample = self._catalog.documents(name)[:self._sample_size]
        self._events.publish(CollectionSchemaViewed(collection=name))
        return CollectionSchema(collection=name, count=count, fields=self._schema.infer(sample))

    def sample(self, name: str, limit: int, *, offset: int = 0, extended_json: bool = False) -> list[Any]:
        self._count_of(name)
        encoder = ExtendedJsonEncoder() if extended_json else self._encoder
        return encoder.encode_many(self._catalog.documents(name)[offset:offset + limit])

    def snippets(self) -> list[Snippet]:
        return self._snippets.load()

    # Running queries --------------------------------------------------------
    def run_query(self, query: str, *, limit: int,
                  custom_collections: Mapping[str, Sequence[Any]] | None = None,
                  extended_json: bool = False) -> MongoQueryResult:
        try:
            parsed = self._engine.parse(query)
        except QueryFailed:
            self._events.publish(MongoQueryExecuted(collections=(), ok=False))
            raise
        names = parsed.referenced_collections()
        progress.report(0.15, "Reading the collections", ", ".join(names), "prepare")
        collections = self._collections_for(parsed, self._decode_custom(custom_collections or {}))
        try:
            result = self._engine.run_parsed(parsed, collections, limit=limit, extended_json=extended_json)
        except QueryFailed:
            self._events.publish(MongoQueryExecuted(collections=names, ok=False))
            raise
        self._events.publish(MongoQueryExecuted(collections=names, ok=True))
        return result

    def _collections_for(self, parsed: ParsedQuery,
                         custom: dict[str, list[dict[str, Any]]]) -> dict[str, list[dict[str, Any]]]:
        """Only the collections the query references: the user's own first, then practice data."""
        bundled = {info.name for info in self._catalog.list()}
        collections: dict[str, list[dict[str, Any]]] = {}
        for name in parsed.referenced_collections():
            if name in custom:
                collections[name] = custom[name]
            elif name in bundled:
                collections[name] = self._catalog.documents(name)
        return collections

    def _decode_custom(self, raw: Mapping[str, Sequence[Any]]) -> dict[str, list[dict[str, Any]]]:
        limits = self._custom_limits
        if len(raw) > limits.max_collections:
            raise ValidationFailed(f"At most {limits.max_collections} custom collections can be sent")
        if sum(len(docs) for docs in raw.values()) > limits.max_documents:
            raise ValidationFailed(f"Custom collections may hold at most {limits.max_documents} documents in total")
        decoded: dict[str, list[dict[str, Any]]] = {}
        for name, documents in raw.items():
            if not is_valid_collection_name(name):
                raise ValidationFailed(f"Invalid collection name {name!r}")
            try:
                decoded[name] = decode_extended_json(list(documents))
            except ValueError as exc:
                raise ValidationFailed(f"Collection {name!r}: {exc}") from exc
        return decoded

    def _count_of(self, name: str) -> int:
        for info in self._catalog.list():
            if info.name == name:
                return info.document_count
        raise NotFound(f"Collection {name!r} not found")
