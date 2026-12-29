"""Mongo playground HTTP API (public: practice data only, no personal data).

GET  /api/v1/mongo/collections                  practice collections and sizes
GET  /api/v1/mongo/collections/{name}/schema    inferred field types
GET  /api/v1/mongo/collections/{name}/sample    a few documents
POST /api/v1/mongo/queries                      run a mongo-shell query (rate limited; NDJSON progress on request)

``?format=extended`` on sample and queries returns documents as relaxed Extended
JSON (``{"$oid": ...}``, ``{"$date": ...}``) instead of plain strings.
GET  /api/v1/mongo/snippets                     built-in query snippets
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.schema import PageOut
from codeleaf.common.http.streaming import stream_response, wants_stream
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.contracts.query_engines import PLAYGROUND_QUERY_RULE
from codeleaf.services.mongo_playground.api.schemas import (
    CollectionOut,
    QueryIn,
    QueryOut,
    SampleOut,
    SchemaOut,
    SnippetOut,
)
from codeleaf.services.mongo_playground.application.service import MongoPlaygroundService

RATE_RULE = PLAYGROUND_QUERY_RULE  # shared with the other playground (one budget for all queries)
_FORMAT = Query(default="plain", pattern="^(plain|extended)$",
                description="plain: ObjectId/Date as strings; extended: relaxed Extended JSON")


def build_router(service: MongoPlaygroundService, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/mongo", tags=["mongo playground"])

    @router.get("/collections", response_model=PageOut[CollectionOut])
    def list_collections() -> PageOut[CollectionOut]:
        items = [CollectionOut.of(summary) for summary in service.collections()]
        return PageOut[CollectionOut](items=items, total=len(items))

    @router.get("/collections/{name}/schema", response_model=SchemaOut)
    def collection_schema(name: str) -> SchemaOut:
        return SchemaOut.of(service.schema(name))

    @router.get("/collections/{name}/sample", response_model=SampleOut)
    def collection_sample(name: str, limit: int = Query(default=5, ge=1, le=50),
                          offset: int = Query(default=0, ge=0, description="Documents to skip, for paging"),
                          format: str = _FORMAT) -> SampleOut:  # noqa: A002 - public query parameter name
        return SampleOut(collection=name, documents=service.sample(name, limit, offset=offset,
                                                                   extended_json=format == "extended"))

    @router.post("/queries", response_model=QueryOut, dependencies=[Depends(rate_limited(limiter, RATE_RULE))])
    def run_query(body: QueryIn, request: Request, format: str = _FORMAT):  # noqa: A002 - public query parameter name
        def work() -> QueryOut:
            return QueryOut.of(service.run_query(body.query, limit=body.limit, custom_collections=body.collections,
                                                 extended_json=format == "extended"))

        return stream_response(work) if wants_stream(request) else work()

    @router.get("/snippets", response_model=PageOut[SnippetOut])
    def list_snippets() -> PageOut[SnippetOut]:
        items = [SnippetOut.of(snippet) for snippet in service.snippets()]
        return PageOut[SnippetOut](items=items, total=len(items))

    return router
