"""Running an exam from the console (needs the exam service). Every write needs an operator.

GET    /api/v1/admin/exams/{id}/control                       current title, settings, schedule and lock
PATCH  /api/v1/admin/exams/{id}                               {"title"?, "settings"?: {...}}
PUT    /api/v1/admin/exams/{id}/schedule                      {"startAt": ISO|null, "confirmed",
                                                               "tzOffsetMinutes", "tzLabel"}
POST   /api/v1/admin/exams/{id}/start                         start now, whatever was scheduled
POST   /api/v1/admin/exams/{id}/extend                        {"minutes"}: more time for a running timed exam
PUT    /api/v1/admin/exams/{id}/lock                          {"locked"}: no new students
GET    /api/v1/admin/exams/{id}/participants                  (state, q, sort, page, limit)
GET    /api/v1/admin/exams/{id}/participants/{sid}/submissions
POST   /api/v1/admin/exams/{id}/participants/{sid}/remove     {"reason"?, "keepScore"?}
POST   /api/v1/admin/exams/{id}/participants/{sid}/reinstate  let a removed or finished student go on
POST   /api/v1/admin/exams/{id}/participants/{sid}/submit     hand the exam in for them
GET    /api/v1/admin/exams/{id}/results                       everyone, ranked
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends

from codeleaf.common.errors import ValidationFailed
from codeleaf.common.pagination import clamp_limit
from codeleaf.services.admin.api.control_schemas import (
    ExamPatchIn,
    ExamScheduleIn,
    ExtendIn,
    LockIn,
    RemoveParticipantIn,
)
from codeleaf.services.admin.api.guard import AdminGuard
from codeleaf.services.admin.api.wire import to_wire
from codeleaf.services.admin.application.exam_desk import ExamDesk
from codeleaf.services.admin.domain.model import AdminActor


def build_exam_desk_router(desk: ExamDesk, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin/exams/{room_id}", tags=["admin"])
    _add_exam_routes(router, desk, guard)
    _add_participant_routes(router, desk, guard)
    return router


def _add_exam_routes(router: APIRouter, desk: ExamDesk, guard: AdminGuard) -> None:
    Operator = Annotated[AdminActor, Depends(guard.operator)]

    @router.get("/control", dependencies=[Depends(guard.viewer)])
    def exam_control(room_id: str) -> dict[str, Any]:
        return to_wire(desk.exam(room_id))

    @router.patch("")
    def edit_exam(room_id: str, body: ExamPatchIn, actor: Operator) -> dict[str, Any]:
        settings = body.setting_changes()
        if body.title is None and not settings:
            raise ValidationFailed("Provide a title or at least one setting to change")
        return to_wire(desk.edit(actor, room_id, title=body.title, settings=settings))

    @router.put("/schedule")
    def schedule_exam(room_id: str, body: ExamScheduleIn, actor: Operator) -> dict[str, Any]:
        return to_wire(desk.schedule(actor, room_id, start_at=body.start_at, confirmed=body.confirmed,
                                     tz_offset_minutes=body.tz_offset_minutes, tz_label=body.tz_label))

    @router.post("/start")
    def start_exam(room_id: str, actor: Operator) -> dict[str, Any]:
        return to_wire(desk.start(actor, room_id))

    @router.post("/extend")
    def extend_exam(room_id: str, body: ExtendIn, actor: Operator) -> dict[str, Any]:
        return to_wire(desk.extend(actor, room_id, body.minutes))

    @router.put("/lock")
    def lock_exam(room_id: str, body: LockIn, actor: Operator) -> dict[str, Any]:
        return to_wire(desk.lock(actor, room_id, body.locked))

    @router.get("/results", dependencies=[Depends(guard.viewer)])
    def exam_results(room_id: str) -> dict[str, Any]:
        return to_wire(desk.results(room_id))


def _add_participant_routes(router: APIRouter, desk: ExamDesk, guard: AdminGuard) -> None:
    Operator = Annotated[AdminActor, Depends(guard.operator)]
    viewer = [Depends(guard.viewer)]

    @router.get("/participants", dependencies=viewer)
    def participants(room_id: str, state: str = "", q: str = "", sort: str = "score", page: int = 1,
                     limit: int | None = None) -> dict[str, Any]:
        return to_wire(desk.participants(room_id, state=state, query=q[:80], sort=sort, page=page,
                                         limit=clamp_limit(limit, default=100, maximum=500)))

    @router.get("/participants/{student_id}/submissions", dependencies=viewer)
    def submissions(room_id: str, student_id: str) -> dict[str, Any]:
        return to_wire(desk.submissions(room_id, student_id))

    @router.post("/participants/{student_id}/remove")
    def remove(room_id: str, student_id: str, body: RemoveParticipantIn, actor: Operator) -> dict[str, Any]:
        return to_wire(desk.remove(actor, room_id, student_id, reason=body.reason, keep_score=body.keep_score))

    @router.post("/participants/{student_id}/reinstate")
    def reinstate(room_id: str, student_id: str, actor: Operator) -> dict[str, Any]:
        return to_wire(desk.reinstate(actor, room_id, student_id))

    @router.post("/participants/{student_id}/submit")
    def submit_for(room_id: str, student_id: str, actor: Operator) -> dict[str, Any]:
        return to_wire(desk.submit_for(actor, room_id, student_id))
