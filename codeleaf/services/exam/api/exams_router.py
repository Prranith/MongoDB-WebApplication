"""Exams: creation, the mentor's own list, the role-aware view, status poll, rules, schedule,
lifecycle and the manual email request."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Body, Query, Response
from fastapi.responses import JSONResponse

from codeleaf.common.clock import iso
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.services.exam.api.common import PREFIX, RoomId, User
from codeleaf.services.exam.api.schemas import CreateExamIn, EmailRequestIn, ScheduleIn, SettingsIn, StartIn
from codeleaf.services.exam.application.projections import settings_view
from codeleaf.services.exam.application.services import ExamServices
from codeleaf.services.exam.domain.exam import Exam

RULE_EMAIL = "exam.email"


def _lifecycle_view(exam: Exam) -> dict[str, Any]:
    return {"roomId": exam.room_id, "status": exam.status.value, "locked": exam.closed_to_new_students,
            "startedAt": iso(exam.started_at), "endedAt": iso(exam.ended_at), "endReason": exam.end_reason or None}


def _schedule_view(exam: Exam) -> dict[str, Any]:
    s = exam.schedule
    return {"roomId": exam.room_id, "schedule": {"startAt": iso(s.start_at), "confirmed": s.confirmed,
                                                 "tzOffsetMinutes": s.tz_offset_minutes, "tzLabel": s.tz_label}
            if s else None}


def build_exams_router(services: ExamServices, limiter: RateLimitGate) -> APIRouter:
    """Compose the exam routes from cohesive groups; each group adds its routes to one router."""
    router = APIRouter(prefix=PREFIX, tags=["exams"])
    _add_hosting_routes(router, services)
    _add_configuration_routes(router, services)
    _add_lifecycle_routes(router, services)
    _add_mentor_desk_routes(router, services, limiter)
    return router


def _add_hosting_routes(router: APIRouter, services: ExamServices) -> None:
    """Create, list, read and discard exams."""

    @router.get("")
    def list_my_exams(user: User, mine: bool = Query(True, description="Only true: exams you host"),
                      status: str = Query("", max_length=40,
                                          description="waiting, live, ended, active; comma-separated"),
                      limit: int = Query(20, ge=1, le=100), cursor: str | None = Query(None, max_length=400)) -> dict:
        if not mine:
            raise ValidationFailed("Only your own exams can be listed (mine=true)",
                                   details={"fields": {"mine": "must be true"}})
        page = services.hosted.page(user, status=status, limit=limit, cursor=cursor)
        return {"items": page.items, "nextCursor": page.next_cursor, "total": page.total}

    @router.post("", status_code=201)
    def create_exam(body: CreateExamIn, user: User) -> dict[str, Any]:
        exam = services.authoring.create(
            user, title=body.title, settings=body.settings.changes() if body.settings else None,
            room_id=body.room_id, reservation_token=body.reservation_token,
            schedule=body.schedule.request() if body.schedule else None)
        return services.queries.view(exam.room_id, user)

    @router.get("/{exam_id}")
    def get_exam(room_id: RoomId, user: User) -> dict[str, Any]:
        return services.queries.view(room_id, user)

    @router.get("/{exam_id}/status")
    def get_status(room_id: RoomId, user: User) -> dict[str, Any]:
        return services.queries.status(room_id, user)

    @router.delete("/{exam_id}", status_code=204)
    def delete_exam(room_id: RoomId, user: User, force: bool = Query(False)) -> Response:
        services.removal.discard(room_id, user, force=force)
        return Response(status_code=204)


def _add_configuration_routes(router: APIRouter, services: ExamServices) -> None:
    """Rules and schedule, editable before the exam starts."""

    @router.patch("/{exam_id}/settings")
    def update_settings(room_id: RoomId, body: SettingsIn, user: User) -> dict[str, Any]:
        exam = services.authoring.update_settings(room_id, user, body.changes())
        return {"roomId": exam.room_id, "settings": settings_view(exam.settings)}

    @router.put("/{exam_id}/schedule")
    def set_schedule(room_id: RoomId, body: ScheduleIn, user: User) -> dict[str, Any]:
        return _schedule_view(services.authoring.set_schedule(room_id, user, body.request()))


def _add_lifecycle_routes(router: APIRouter, services: ExamServices) -> None:
    """Start, end, lock and unlock."""

    @router.post("/{exam_id}/start")
    def start_exam(room_id: RoomId, user: User, body: Annotated[StartIn | None, Body()] = None) -> dict[str, Any]:
        body = body or StartIn()
        result = services.lifecycle.start(room_id, user, override_schedule=body.override_schedule,
                                          tz_offset_minutes=body.tz_offset_minutes, tz_label=body.tz_label)
        return {**_lifecycle_view(result.exam), "alreadyLive": result.already_live}

    @router.post("/{exam_id}/end")
    def end_exam(room_id: RoomId, user: User) -> dict[str, Any]:
        result = services.lifecycle.end(room_id, user)
        return {**_lifecycle_view(result.exam), "alreadyEnded": result.already_ended}

    @router.post("/{exam_id}/lock")
    def lock_exam(room_id: RoomId, user: User) -> dict[str, Any]:
        return _lifecycle_view(services.lifecycle.set_locked(room_id, user, True))

    @router.post("/{exam_id}/unlock")
    def unlock_exam(room_id: RoomId, user: User) -> dict[str, Any]:
        return _lifecycle_view(services.lifecycle.set_locked(room_id, user, False))


def _add_mentor_desk_routes(router: APIRouter, services: ExamServices, limiter: RateLimitGate) -> None:
    """The mentor's side requests: emails and sandbox warm-up."""

    @router.post("/{exam_id}/emails", status_code=202)
    def request_email(room_id: RoomId, body: EmailRequestIn, user: User) -> JSONResponse:
        """Ask for the exam details (or, once ended, the results) by email; sent by the notification service."""
        limiter.check(RULE_EMAIL, user.subject)
        request = services.emails.request(room_id, user, kind=body.kind, tz_offset_minutes=body.tz_offset_minutes,
                                          tz_label=body.tz_label)
        return JSONResponse({"roomId": request.room_id, "kind": request.kind, "requestId": request.request_id,
                             "requestedAt": iso(request.requested_at)}, status_code=202)

    @router.post("/{exam_id}/warmup")
    def warmup(room_id: RoomId, user: User) -> dict[str, Any]:
        return services.runs.warmup(room_id, user)
