"""Analytics HTTP API (public: the home page loads before sign-in).

POST /api/v1/analytics/launches    record a visit, returns the summary
POST /api/v1/analytics/heartbeats  keep the visitor counted as active
GET  /api/v1/analytics/summary     current counters
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.services.analytics.api.schemas import ClientIn, SummaryOut
from codeleaf.services.analytics.application.service import AnalyticsService

RATE_RULE = "analytics.write"


def build_router(service: AnalyticsService, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/analytics", tags=["analytics"])
    throttle = Depends(rate_limited(limiter, RATE_RULE))

    @router.post("/launches", response_model=SummaryOut, dependencies=[throttle])
    def record_launch(body: ClientIn) -> SummaryOut:
        return SummaryOut.of(service.record_launch(body.client_id))

    @router.post("/heartbeats", status_code=204, dependencies=[throttle])
    def heartbeat(body: ClientIn) -> Response:
        service.heartbeat(body.client_id)
        return Response(status_code=204)

    @router.get("/summary", response_model=SummaryOut)
    def summary() -> SummaryOut:
        return SummaryOut.of(service.summary())

    return router
