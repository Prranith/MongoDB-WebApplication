"""Notification HTTP API (mentor only).

GET  /api/v1/notifications/exams/{roomId}          delivery status per email kind
POST /api/v1/notifications/exams/{roomId}/details  send the exam details email again now
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from codeleaf.common.ratelimit import RateLimitGate, RateRule
from codeleaf.common.security import Principal, require_user
from codeleaf.contracts import room_ids
from codeleaf.services.notification.api.schemas import DetailsRequestIn, DetailsSentOut, ExamNotificationsOut
from codeleaf.services.notification.application.exam_notifications import ExamNotificationService
from codeleaf.services.notification.domain.time_format import Zone

CurrentUser = Annotated[Principal, Depends(require_user)]

RESEND_RULE = "notification.resend"
RATE_RULES: dict[str, RateRule] = {
    RESEND_RULE: RateRule(burst=3, every=60, description="Exam details email re-sends per mentor"),
}


def build_router(service: ExamNotificationService, limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/notifications", tags=["notifications"])

    @router.get("/exams/{room_id}", response_model=ExamNotificationsOut)
    def exam_status(room_id: str, principal: CurrentUser) -> ExamNotificationsOut:
        records = service.status(room_id, principal.user_id)
        return ExamNotificationsOut.of(room_ids.normalize(room_id), records)

    @router.post("/exams/{room_id}/details", response_model=DetailsSentOut)
    def resend_details(room_id: str, body: DetailsRequestIn,
                       principal: CurrentUser) -> DetailsSentOut:
        limiter.check(RESEND_RULE, principal.subject)
        report = service.resend_details(room_id, principal.user_id, Zone.of(body.tz_offset_minutes, body.tz_label))
        return DetailsSentOut.of(report)

    return router
