"""Exam rooms (needs the exam service), meeting rooms (needs the meeting service) and
stored files (needs the media service).

GET    /api/v1/admin/exams               list (status: one or a comma list e.g. live,waiting; before|cursor, limit)
GET    /api/v1/admin/exams/{id}          paper, participants page (page, limit, q), telemetry
GET    /api/v1/admin/exams/{id}/paper    questions, datasets (with samples), paper audit
GET    /api/v1/admin/exams/{id}/media    uploaded files and the questions using them (needs media)
GET    /api/v1/admin/exams/{id}/jobs     jobs submitted for the room (needs jobs; before|cursor, limit)
POST   /api/v1/admin/exams/{id}/end      force-end a running exam
DELETE /api/v1/admin/exams/{id}          purge the exam and its data
GET    /api/v1/admin/meetings            list (status: open|closed; before|cursor, limit)
GET    /api/v1/admin/meetings/{id}       room, participants, event log
GET    /api/v1/admin/meetings/{id}/events            newest stored events (kind, limit) and their counts
POST   /api/v1/admin/meetings/{id}/participants/{peer}/remove   {"barAccount"?}: take one person out
POST   /api/v1/admin/meetings/{id}/close close the meeting (kept, closed, until it expires)
DELETE /api/v1/admin/meetings/{id}       remove the meeting at once
GET    /api/v1/admin/media/{id}          a stored file's bytes (images open inline)
"""

from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import StreamingResponse

from codeleaf.common.pagination import clamp_limit
from codeleaf.services.admin.api.control_schemas import RemovePeerIn
from codeleaf.services.admin.api.guard import AdminGuard
from codeleaf.services.admin.api.schemas import TimePageOut
from codeleaf.services.admin.api.wire import parse_before, to_wire
from codeleaf.services.admin.application.rooms import ExamAdministration, MediaViewer, MeetingAdministration
from codeleaf.services.admin.domain.model import AdminActor


def build_exams_router(exams: ExamAdministration, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin/exams", tags=["admin"])
    Operator = Annotated[AdminActor, Depends(guard.operator)]
    viewer = [Depends(guard.viewer)]

    @router.get("", response_model=TimePageOut, dependencies=viewer)
    def list_exams(status: str = "", before: str | None = None, cursor: str | None = None,
                   limit: int | None = None) -> TimePageOut:
        page = exams.list(status=status[:40], before=parse_before(before, cursor),
                          limit=clamp_limit(limit, default=50, maximum=200))
        return TimePageOut.of(page)

    @router.get("/{room_id}", dependencies=viewer)
    def exam_detail(room_id: str, page: int = 1, limit: int | None = None, q: str = "") -> dict[str, Any]:
        return to_wire(exams.detail(room_id, page=page, limit=clamp_limit(limit, default=25, maximum=100), query=q))

    @router.get("/{room_id}/paper", dependencies=viewer)
    def exam_paper(room_id: str) -> dict[str, Any]:
        return to_wire(exams.paper(room_id))

    @router.get("/{room_id}/media", dependencies=viewer)
    def exam_media(room_id: str) -> dict[str, Any]:
        return to_wire(exams.media(room_id))

    @router.get("/{room_id}/jobs", response_model=TimePageOut, dependencies=viewer)
    def exam_jobs(room_id: str, before: str | None = None, cursor: str | None = None,
                  limit: int | None = None) -> TimePageOut:
        page = exams.jobs(room_id, before=parse_before(before, cursor),
                          limit=clamp_limit(limit, default=50, maximum=200))
        return TimePageOut.of(page)

    @router.post("/{room_id}/end")
    def end_exam(room_id: str, actor: Operator) -> dict[str, Any]:
        return to_wire(exams.end(actor, room_id))

    @router.delete("/{room_id}", status_code=204)
    def purge_exam(room_id: str, actor: Operator) -> Response:
        exams.purge(actor, room_id)
        return Response(status_code=204)

    return router


def build_meetings_router(meetings: MeetingAdministration, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin/meetings", tags=["admin"])
    Operator = Annotated[AdminActor, Depends(guard.operator)]

    @router.get("", response_model=TimePageOut, dependencies=[Depends(guard.viewer)])
    def list_meetings(status: str = "", before: str | None = None, cursor: str | None = None,
                      limit: int | None = None) -> TimePageOut:
        page = meetings.list(before=parse_before(before, cursor), limit=clamp_limit(limit, default=50, maximum=200),
                             status=status[:20])
        return TimePageOut.of(page)

    @router.get("/{room_id}", dependencies=[Depends(guard.viewer)])
    def meeting_detail(room_id: str) -> dict[str, Any]:
        return to_wire(meetings.detail(room_id))

    @router.get("/{room_id}/events", dependencies=[Depends(guard.viewer)])
    def meeting_events(room_id: str, kind: str = "", limit: int | None = None) -> dict[str, Any]:
        return to_wire(meetings.events(room_id, kind=kind[:40], limit=clamp_limit(limit, default=100, maximum=500)))

    @router.post("/{room_id}/participants/{peer_id}/remove", status_code=204)
    def remove_participant(room_id: str, peer_id: str, body: RemovePeerIn, actor: Operator) -> Response:
        meetings.remove_participant(actor, room_id, peer_id[:120], bar_account=body.bar_account)
        return Response(status_code=204)

    @router.post("/{room_id}/close", status_code=204)
    def close_meeting(room_id: str, actor: Operator) -> Response:
        meetings.close(actor, room_id)
        return Response(status_code=204)

    @router.delete("/{room_id}", status_code=204)
    def delete_meeting(room_id: str, actor: Operator) -> Response:
        meetings.delete(actor, room_id)
        return Response(status_code=204)

    return router


def build_media_router(viewer: MediaViewer, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin/media", tags=["admin"])

    @router.get("/{media_id}", response_class=StreamingResponse, dependencies=[Depends(guard.viewer)])
    def media_file(media_id: str, request: Request) -> Response:
        found = viewer.read(media_id)
        etag = f'"{found.etag}"' if found.etag else ""
        headers = {"Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff",
                   "Content-Security-Policy": "default-src 'none'; sandbox"}
        if etag:
            headers["ETag"] = etag
            if request.headers.get("if-none-match") == etag:
                getattr(found.content, "close", lambda: None)()
                return Response(status_code=304, headers=headers)
        headers["Content-Length"] = str(found.ref.size)
        headers["Content-Disposition"] = f"inline; filename*=UTF-8''{quote(found.ref.name)}"
        return StreamingResponse(found.content, media_type=found.ref.mime_type, headers=headers)

    return router
