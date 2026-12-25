"""Small HTTP helpers shared by the exam routers."""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated, Any

from fastapi import Depends, Path, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from codeleaf.common.http.streaming import respond
from codeleaf.common.security import Principal, require_user
from codeleaf.contracts.jobs import JobView, http_outcome
from codeleaf.contracts.room_ids import normalize

PREFIX = "/api/v1/exams"


def _room_id(exam_id: str = Path(..., max_length=40, description="Room number; spaces and dashes allowed")) -> str:
    return normalize(exam_id)


RoomId = Annotated[str, Depends(_room_id)]
User = Annotated[Principal, Depends(require_user)]


def outcome(result: Any) -> tuple[int, Any]:
    """A job view maps through the jobs contract; anything else is a plain 200 result."""
    if isinstance(result, JobView):
        return http_outcome(result)
    return 200, result


async def work_response(request: Request, work: Callable[[], Any]):
    """A 200 result, a 202 queued job or the job's error: as JSON, or as the
    final ``result`` line of an NDJSON progress stream (same status and body)."""
    def run() -> JSONResponse:
        status, body = outcome(work())
        return JSONResponse(jsonable_encoder(body), status_code=status)

    return await respond(request, run)
