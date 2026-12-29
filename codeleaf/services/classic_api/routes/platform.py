"""Platform status for the classic app.

| classic route             | v1 route              |
|---------------------------|-----------------------|
| GET /api/platform/status  | GET /platform/status  |

Same body as v1. When platform controls are not enabled it says that everything is on.
"""

from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from codeleaf.services.classic_api.gateway import V1Gateway, classic_json

ALL_ON = {"status": "ok", "maintenance": {"enabled": False, "includeRunning": False, "message": ""},
          "announcement": None, "disabledFeatures": [], "asOf": None}


def build_router() -> APIRouter:
    router = APIRouter(prefix="/api/platform", tags=["classic"])

    @router.get("/status")
    async def status(request: Request) -> JSONResponse:
        reply = await V1Gateway(request).call("GET", "/platform/status")
        return classic_json(reply.body if reply.ok else ALL_ON)

    return router
