"""Classic MongoDB-playground reads: snippets, collections, schemas.

| classic route                    | v1 route(s)                                   |
|----------------------------------|-----------------------------------------------|
| GET /api/snippets                | GET /mongo/snippets                           |
| GET /api/collections             | GET /mongo/collections                        |
| GET /api/schema                  | GET /mongo/collections + each /schema         |
| GET /api/schema/{collection}     | GET /mongo/collections/{collection}/schema    |
"""

from __future__ import annotations

import asyncio
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from codeleaf.services.classic_api.gateway import V1Gateway, classic_error, classic_json, translate

SNIPPET_FIELDS = ("name", "prefix", "body", "description", "category")


def snippets_by_category(body: dict[str, Any]) -> dict[str, Any]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    for item in body.get("items", []):
        grouped.setdefault(item.get("category", ""), []).append({key: item.get(key) for key in SNIPPET_FIELDS})
    return {"snippets": grouped}


def collection_list(body: dict[str, Any]) -> dict[str, Any]:
    return {"collections": [{"name": item["name"], "count": item.get("count", 0)} for item in body.get("items", [])]}


def collection_schema(body: dict[str, Any]) -> dict[str, Any]:
    return {"collection": body.get("collection"), "count": body.get("count", 0), "schema": body.get("fields", {})}


def build_router() -> APIRouter:
    router = APIRouter(prefix="/api", tags=["classic"])

    @router.get("/snippets")
    async def snippets(request: Request) -> JSONResponse:
        return translate(await V1Gateway(request).call("GET", "/mongo/snippets"), snippets_by_category)

    @router.get("/collections")
    async def collections(request: Request) -> JSONResponse:
        return translate(await V1Gateway(request).call("GET", "/mongo/collections"), collection_list)

    @router.get("/schema")
    async def schemas(request: Request) -> JSONResponse:
        gateway = V1Gateway(request)
        listing = await gateway.call("GET", "/mongo/collections")
        if not listing.ok:
            return classic_error(listing)
        names = [item["name"] for item in listing.body.get("items", [])]
        replies = await asyncio.gather(*(gateway.call("GET", f"/mongo/collections/{quote(n, safe='')}/schema")
                                         for n in names))
        return classic_json({"schemas": {name: reply.body.get("fields", {}) if reply.ok else {}
                                         for name, reply in zip(names, replies, strict=True)}})

    @router.get("/schema/{collection}")
    async def schema(collection: str, request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", f"/mongo/collections/{quote(collection, safe='')}/schema")
        return translate(reply, collection_schema)

    return router
