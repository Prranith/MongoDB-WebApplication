from __future__ import annotations

from typing import Any

from pydantic import Field

from codeleaf.common.http.schema import ApiModel
from codeleaf.contracts.query_engines import MongoQueryResult
from codeleaf.services.mongo_playground.domain.model import CollectionSchema, CollectionSummary
from codeleaf.services.mongo_playground.domain.snippets import Snippet

MAX_QUERY_CHARS = 100_000


class CollectionOut(ApiModel):
    name: str
    count: int

    @classmethod
    def of(cls, summary: CollectionSummary) -> "CollectionOut":
        return cls(name=summary.name, count=summary.count)


class SchemaOut(ApiModel):
    collection: str
    count: int
    fields: dict[str, list[str]]

    @classmethod
    def of(cls, schema: CollectionSchema) -> "SchemaOut":
        return cls(collection=schema.collection, count=schema.count, fields=schema.fields)


class SampleOut(ApiModel):
    collection: str
    documents: list[Any]


class QueryIn(ApiModel):
    model_config = ApiModel.model_config | {"str_strip_whitespace": False}

    query: str = Field(min_length=1, max_length=MAX_QUERY_CHARS)
    limit: int = Field(default=100, ge=1, le=1000)
    collections: dict[str, list[dict[str, Any]]] | None = Field(
        default=None, description="Your own collections as Extended JSON, by name. They shadow practice data.")


class QueryOut(ApiModel):
    documents: list[Any]
    count: int
    operation: str
    collection: str
    duration_ms: float
    truncated: bool
    translated: str

    @classmethod
    def of(cls, result: MongoQueryResult) -> "QueryOut":
        return cls(documents=result.documents, count=len(result.documents), operation=result.operation,
                   collection=result.collection, duration_ms=result.duration_ms, truncated=result.truncated,
                   translated=result.translated)


class SnippetOut(ApiModel):
    name: str
    prefix: str
    body: str
    description: str
    category: str
    tags: list[str]

    @classmethod
    def of(cls, snippet: Snippet) -> "SnippetOut":
        return cls(name=snippet.name, prefix=snippet.prefix, body=snippet.body, description=snippet.description,
                   category=snippet.category, tags=list(snippet.tags))
