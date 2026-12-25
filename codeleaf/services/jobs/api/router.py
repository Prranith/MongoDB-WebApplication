"""Jobs HTTP API.

GET  /api/v1/jobs/{jobId}  follow a job you submitted: 200 result | 202 {job} | error
POST /api/v1/jobs/drain    webhook (X-Drain-Secret): run queued jobs -> {finished}
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Header, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse

from codeleaf.common.errors import NotFound
from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.schema import ErrorResponse
from codeleaf.common.ids import constant_time_equals
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import caller_subject
from codeleaf.contracts.jobs import http_outcome
from codeleaf.services.jobs.api.schemas import DrainOut, JobAcceptedOut
from codeleaf.services.jobs.application.queue_service import JobQueueService

POLL_RATE_RULE = "jobs.poll"


def build_router(queue: JobQueueService, limiter: RateLimitGate, *, drain_secret: str,
                 drain_seconds: float) -> APIRouter:
    router = APIRouter(prefix="/api/v1/jobs", tags=["jobs"])

    @router.post("/drain", response_model=DrainOut, responses={404: {"model": ErrorResponse}})
    def drain(x_drain_secret: str = Header(default="")) -> DrainOut:
        # Any failed check looks exactly like a missing route.
        if not drain_secret or not x_drain_secret or not constant_time_equals(x_drain_secret, drain_secret):
            raise NotFound("Not Found")
        return DrainOut(finished=queue.drain(seconds=drain_seconds))

    @router.get("/{job_id}", dependencies=[Depends(rate_limited(limiter, POLL_RATE_RULE))],
                responses={200: {"description": "The job's result"}, 202: {"model": JobAcceptedOut},
                           404: {"model": ErrorResponse}})
    def get_job(job_id: str, request: Request) -> JSONResponse:
        view = queue.poll(job_id, owner=caller_subject(request))
        status, body = http_outcome(view)
        return JSONResponse(jsonable_encoder(body), status_code=status)

    return router
