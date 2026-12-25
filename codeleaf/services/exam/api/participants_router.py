"""Participants: joining, the roster, removal, reinstatement, finishing, withdrawing."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Body, Query, Response

from codeleaf.services.exam.api.common import PREFIX, RoomId, User
from codeleaf.services.exam.api.schemas import JoinIn, WithdrawIn
from codeleaf.services.exam.application.projections import ParticipantProjector, submission_view
from codeleaf.services.exam.application.services import ExamServices


def build_participants_router(services: ExamServices) -> APIRouter:
    router = APIRouter(prefix=PREFIX, tags=["exam participants"])

    @router.post("/{exam_id}/participants")
    def join(room_id: RoomId, body: JoinIn, user: User, response: Response) -> dict[str, Any]:
        result = services.participation.join(room_id, user, body.form())
        response.status_code = 200 if result.rejoined else 201
        return {"roomId": result.exam.room_id, "title": result.exam.title, "status": result.exam.status.value,
                "locked": result.exam.closed_to_new_students, "rejoined": result.rejoined,
                "participant": ParticipantProjector.own(result.participant)}

    @router.get("/{exam_id}/participants")
    def roster(room_id: RoomId, user: User, limit: int = Query(100, ge=1, le=1000), cursor: str | None = None,
               state: str = Query("", pattern="^(|active|finished|removed)$")) -> dict[str, Any]:
        viewer, page = services.roster.list(room_id, user, limit=limit, cursor=cursor, state=state)
        if viewer.is_mentor:
            items = [ParticipantProjector.mentor(p, (page.violations or {}).get(p.student_id)) for p in page.items]
        else:
            items = [ParticipantProjector.public(p) for p in page.items]
        return {"items": items, "nextCursor": page.next_cursor, "total": page.total}

    @router.delete("/{exam_id}/participants/{student_id}", status_code=204)
    def remove(room_id: RoomId, student_id: str, user: User, keep_score: bool = Query(False, alias="keepScore")):
        services.moderation.remove(room_id, user, student_id, keep_score=keep_score)
        return Response(status_code=204)

    @router.post("/{exam_id}/participants/{student_id}/reinstate")
    def reinstate(room_id: RoomId, student_id: str, user: User) -> dict[str, Any]:
        return ParticipantProjector.mentor(services.moderation.reinstate(room_id, user, student_id))

    @router.post("/{exam_id}/participants/{student_id}/finish")
    def finish(room_id: RoomId, student_id: str, user: User) -> dict[str, Any]:
        return ParticipantProjector.own(services.participation.finish(room_id, user, student_id))

    @router.post("/{exam_id}/participants/{student_id}/withdraw")
    def withdraw(room_id: RoomId, student_id: str, user: User,
                 body: Annotated[WithdrawIn | None, Body()] = None) -> dict[str, Any]:
        reason = body.reason if body else ""
        return ParticipantProjector.own(services.participation.withdraw(room_id, user, student_id, reason))

    @router.get("/{exam_id}/participants/{student_id}/submissions")
    def submissions(room_id: RoomId, student_id: str, user: User) -> dict[str, Any]:
        records = services.submissions.history(room_id, user, student_id)
        return {"items": [submission_view(r) for r in sorted(records, key=lambda r: r.question_id)],
                "nextCursor": None, "total": len(records)}

    return router
