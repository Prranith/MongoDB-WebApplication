"""SQL playground HTTP API (public: practice data only).

POST /api/v1/sql/queries   run a SQL script over the sandbox tables (rate limited; NDJSON progress on request)
GET  /api/v1/sql/tables    the default practice tables and their columns
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.schema import PageOut
from codeleaf.common.http.streaming import stream_response, wants_stream
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.contracts.query_engines import PLAYGROUND_QUERY_RULE
from codeleaf.services.sql_playground.api.schemas import SqlQueryIn, SqlQueryOut, TableOut
from codeleaf.services.sql_playground.application.service import SqlPlaygroundService

RATE_RULE = PLAYGROUND_QUERY_RULE  # shared with the other playground (one budget for all queries)


def build_router(service: SqlPlaygroundService, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/sql", tags=["sql playground"])

    @router.post("/queries", response_model=SqlQueryOut, dependencies=[Depends(rate_limited(limiter, RATE_RULE))])
    def run_query(body: SqlQueryIn, request: Request):
        def work() -> SqlQueryOut:
            return SqlQueryOut.of(service.run_query(body.query, limit=body.limit, tables=body.tables))

        return stream_response(work) if wants_stream(request) else work()

    @router.get("/tables", response_model=PageOut[TableOut])
    def list_tables() -> PageOut[TableOut]:
        items = [TableOut.of(summary) for summary in service.tables()]
        return PageOut[TableOut](items=items, total=len(items))

    return router
