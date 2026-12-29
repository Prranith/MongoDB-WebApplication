"""Student work during the exam: submissions, runs and dataset queries."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request
from starlette.concurrency import run_in_threadpool

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.streaming import stream_response, wants_stream
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.services.exam.api.common import PREFIX, RoomId, User, work_response
from codeleaf.services.exam.api.schemas import QueryRunIn, RunIn, SubmissionIn
from codeleaf.services.exam.application.services import ExamServices
from codeleaf.services.exam.application.submissions import AutosaveResult, SubmitCommand

RULE_RUN = "exam.run"
RULE_QUERY = "exam.query"
RULE_SUBMIT = "exam.submit"


def _autosave_view(result: AutosaveResult) -> dict[str, Any]:
    return {"questionId": result.question_id, "autosaved": True, "score": result.score, "maxScore": result.max_score}


def build_work_router(services: ExamServices, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix=PREFIX, tags=["exam work"])

    def throttle(room_id: str, user, rule: str) -> None:
        """A removed student is told so (403) before any throttling (429), as the original product did.

        Reads several databases, so the async routes call it off the event loop.
        """
        viewer = services.access.viewer(room_id, user)
        if viewer.participant is not None and viewer.participant.removed is not None:
            viewer.participant.require_active()
        limiter.check(rule, user.subject)

    @router.post("/{exam_id}/submissions")
    async def submit(room_id: RoomId, body: SubmissionIn, user: User, request: Request):
        if not body.autosave:   # autosaves are cheap writes; graded work is throttled
            await run_in_threadpool(throttle, room_id, user, RULE_RUN if body.dry_run else RULE_SUBMIT)
        command = SubmitCommand(body.question_id, body.answer.to_domain(), body.autosave, body.dry_run,
                                body.submission_key)

        def work() -> Any:
            result = services.submissions.submit(room_id, user, command)
            return _autosave_view(result) if isinstance(result, AutosaveResult) else result

        return await work_response(request, work)

    @router.post("/{exam_id}/runs")
    async def run(room_id: RoomId, body: RunIn, user: User, request: Request):
        await run_in_threadpool(throttle, room_id, user, RULE_RUN)
        return await work_response(request, lambda: services.runs.run(
            room_id, user, question_id=body.question_id, language=body.language, code=body.code, mode=body.mode,
            stdins=body.inputs()))

    @router.post("/{exam_id}/queries", dependencies=[Depends(rate_limited(limiter, RULE_QUERY))])
    def query(room_id: RoomId, body: QueryRunIn, user: User, request: Request):
        def work() -> dict[str, Any]:
            return services.dataset_queries.query(room_id, user, query=body.query, kind=body.kind,
                                                  question_id=body.question_id, dataset_ids=body.dataset_ids,
                                                  limit=body.limit)

        return stream_response(work) if wants_stream(request) else work()

    return router
