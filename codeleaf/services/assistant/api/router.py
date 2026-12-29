"""Assistant HTTP API (open to everyone, like the classic editor assistant; rate limited per caller).

POST /api/v1/assistant/reviews   review a file, optionally with a full corrected version
POST /api/v1/assistant/turns     one conversation turn: an answer, and in edit mode a changed file
                                 (NDJSON progress on request; the stages are listed in application/turns.py)
"""

from __future__ import annotations

import threading
from collections.abc import AsyncIterable, AsyncIterator

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response, StreamingResponse

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.streaming import respond
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.services.assistant.api.schemas import ReviewIn, ReviewOut, TurnIn, TurnOut
from codeleaf.services.assistant.application.service import ReviewService
from codeleaf.services.assistant.application.turns import TurnService
from codeleaf.services.assistant.domain.errors import AssistantUnavailable, TurnCancelled
from codeleaf.services.assistant.domain.model import ReviewRequest

REVIEW_RULE = "assistant.review"
TURN_RULE = "assistant.turn"


def build_router(service: ReviewService, turns: TurnService, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/assistant", tags=["assistant"])

    # A plain ``def`` endpoint: FastAPI runs it in the thread pool, so the
    # blocking upstream call never stalls the event loop.
    @router.post("/reviews", response_model=ReviewOut, dependencies=[Depends(rate_limited(limiter, REVIEW_RULE))])
    def review(body: ReviewIn) -> ReviewOut:
        request = ReviewRequest.create(code=body.code, language=body.language, filename=body.filename,
                                       instruction=body.instruction, auto_fix=body.auto_fix)
        return ReviewOut.of(service.review(request))

    @router.post("/turns", response_model=TurnOut, dependencies=[Depends(rate_limited(limiter, TURN_RULE))])
    async def turn(body: TurnIn, request: Request) -> Response:
        asked = body.to_request()       # refused before the stream opens, so with a real status code
        gone = threading.Event()

        def work() -> TurnOut:
            try:
                return TurnOut.of(turns.reply(asked, cancelled=gone.is_set))
            except TurnCancelled as cancelled:
                raise AssistantUnavailable() from cancelled     # nobody is left to read it

        response = await respond(request, work)
        if isinstance(response, StreamingResponse):
            response.body_iterator = _signal_when_closed(response.body_iterator, gone)
        return response

    return router


async def _signal_when_closed(chunks: AsyncIterable, gone: threading.Event) -> AsyncIterator:
    """Pass the stream on; when the client stops reading, tell the worker so it stops asking the model."""
    try:
        async for chunk in chunks:
            yield chunk
    finally:
        gone.set()
