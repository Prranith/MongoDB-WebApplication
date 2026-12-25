"""Leaderboard and archive; the QStash timer webhook."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from codeleaf.common.errors import Unauthorized, ValidationFailed
from codeleaf.common.logging import get_logger
from codeleaf.services.exam.api.common import PREFIX, RoomId, User
from codeleaf.services.exam.application.results import LeaderboardQuery
from codeleaf.services.exam.application.services import ExamServices

log = get_logger(__name__)
TIMER_WEBHOOK = "/api/v1/webhooks/exam-timer"


def build_results_router(services: ExamServices) -> APIRouter:
    router = APIRouter(prefix=PREFIX, tags=["exam results"])

    @router.get("/{exam_id}/leaderboard")
    def leaderboard(room_id: RoomId, user: User, limit: int = Query(100, ge=1, le=1000), offset: int = Query(0, ge=0),
                    cursor: str | None = None, sort: str = "score", q: str = Query("", max_length=100)) -> dict:
        return services.leaderboard.page(room_id, user, LeaderboardQuery(limit, offset, cursor, sort, q))

    @router.get("/{exam_id}/archive")
    def archive(room_id: RoomId, user: User) -> dict[str, Any]:
        return services.archive.for_mentor(room_id, user)

    @router.get("/{exam_id}/archive/download")
    def archive_download(room_id: RoomId, exp: str | None = None, sig: str | None = None) -> Response:
        """Signed link from the results email: no sign-in, valid until ``exp``."""
        payload = services.archive.for_link(room_id, exp, sig)
        return Response(json.dumps(payload, default=str), media_type="application/json", headers={
            "Content-Disposition": f'attachment; filename="codeleaf-exam-{room_id}-archive.json"',
            "Cache-Control": "no-store"})

    return router


def build_webhook_router(services: ExamServices) -> APIRouter:
    router = APIRouter(tags=["webhooks"])

    @router.post(TIMER_WEBHOOK)
    async def exam_timer(request: Request) -> JSONResponse:
        """QStash wake-up: end a timed exam at its deadline or relay to the next hop.
        Authenticated by the ``Upstash-Signature`` JWT; failures return 500 so QStash retries."""
        raw = await request.body()
        if not services.signature_verifier.verify(request.headers.get("upstash-signature", ""), raw):
            raise Unauthorized("Invalid signature", code="INVALID_SIGNATURE")
        try:
            payload = json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError) as exc:
            raise ValidationFailed("Body must be JSON") from exc
        if not isinstance(payload, dict):
            raise ValidationFailed("Body must be a JSON object")
        result = await run_in_threadpool(services.timer_webhook.handle, payload)
        log.info("exam_timer_called", room_id=payload.get("roomId"), action=result.get("action"),
                 reason=result.get("reason"))
        return JSONResponse(result)

    return router
