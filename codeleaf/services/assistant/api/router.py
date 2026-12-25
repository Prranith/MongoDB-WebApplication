"""Assistant HTTP API (sign-in required).

POST /api/v1/assistant/reviews   review a file, optionally with a full corrected version
"""

from __future__ import annotations

from fastapi import APIRouter, Depends

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import Principal, require_user
from codeleaf.services.assistant.api.schemas import ReviewIn, ReviewOut
from codeleaf.services.assistant.application.service import ReviewService
from codeleaf.services.assistant.domain.model import ReviewRequest

REVIEW_RULE = "assistant.review"


def build_router(service: ReviewService, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/assistant", tags=["assistant"])

    # A plain ``def`` endpoint: FastAPI runs it in the thread pool, so the
    # blocking upstream call never stalls the event loop.
    @router.post("/reviews", response_model=ReviewOut, dependencies=[Depends(rate_limited(limiter, REVIEW_RULE))])
    def review(body: ReviewIn, user: Principal = Depends(require_user)) -> ReviewOut:  # noqa: B008
        request = ReviewRequest.create(code=body.code, language=body.language, filename=body.filename,
                                       instruction=body.instruction, auto_fix=body.auto_fix)
        return ReviewOut.of(service.review(request))

    return router
