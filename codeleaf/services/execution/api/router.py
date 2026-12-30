"""Execution HTTP API (public: the playground works before sign-in).

POST /api/v1/executions            run a program (rate limited; job-backed; NDJSON progress on request)
POST /api/v1/executions/warmup     prepare one language on this server (someone started writing a program)
GET  /api/v1/executions/languages  languages this server runs, and whether each is warm
GET  /api/v1/executions/health     constant probe programs through each runtime (cached, one at a time)
"""

from __future__ import annotations

from collections.abc import Callable

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.schema import PageOut
from codeleaf.common.http.streaming import respond
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import caller_subject
from codeleaf.contracts.jobs import JobView, http_outcome
from codeleaf.services.execution.api.schemas import HealthOut, JobAcceptedOut, LanguageOut, RunIn, RunOut, WarmupIn
from codeleaf.services.execution.application.executor import SandboxExecutor
from codeleaf.services.execution.application.health import HealthService
from codeleaf.services.execution.application.runs import PlaygroundRuns, RunCommand, parse_language
from codeleaf.services.execution.domain.model import label

RATE_RULE = "execution.run"
WARMUP_RULE = "execution.warmup"
#: How long a warm-up answer may wait. It must wait: a serverless host may stop the CPU once it has answered.
WARMUP_SECONDS = 20.0


def build_router(runs: PlaygroundRuns, executor: SandboxExecutor, health: HealthService,
                 limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/executions", tags=["execution"])

    @router.post("", dependencies=[Depends(rate_limited(limiter, RATE_RULE))],
                 responses={200: {"model": RunOut}, 202: {"model": JobAcceptedOut}})
    async def run_program(body: RunIn, request: Request):
        command = RunCommand.create(body.language, body.source, body.stdin, body.filename)
        owner = caller_subject(request)
        return await _respond_with_job(request, lambda: runs.submit(command, owner))

    @router.post("/warmup", response_model=LanguageOut, dependencies=[Depends(rate_limited(limiter, WARMUP_RULE))])
    def warm_up(body: WarmupIn) -> LanguageOut:
        language = parse_language(body.language)
        ready = language in executor.wait_ready([language], WARMUP_SECONDS)
        return LanguageOut(id=language.value, label=label(language), ready=ready)

    @router.get("/languages", response_model=PageOut[LanguageOut])
    def languages() -> PageOut[LanguageOut]:
        items = [LanguageOut(id=language.value, label=label(language), ready=executor.is_ready(language))
                 for language in executor.languages()]
        return PageOut[LanguageOut](items=items, total=len(items))

    @router.get("/health", response_model=HealthOut, response_model_exclude_none=True)
    def runtime_health(lang: str = Query(default="", description="Comma-separated languages; default all"),
                       wait: str = Query(default="", description="1: wait for runtimes still warming up")):
        return health.check([part for part in lang.split(",") if part.strip()], wait=wait in {"1", "true"})

    return router


async def _respond_with_job(request: Request, submit: Callable[[], JobView]):
    """Map a job view to HTTP: 200 result | 202 {job} | error envelope (JSON or NDJSON alike)."""
    def outcome() -> JSONResponse:
        status, body = http_outcome(submit())
        return JSONResponse(body, status_code=status)

    return await respond(request, outcome)
