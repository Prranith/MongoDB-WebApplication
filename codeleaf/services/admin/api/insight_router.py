"""The status board, the event stream and spreadsheet exports.

GET /api/v1/admin/pulse                      projects, clusters, live rooms, error rate, queue, switches
GET /api/v1/admin/events                     one stream: administrators' actions, sign-ins, platform events
                                             (source, actor, action, target, outcome, since, until, cursor, limit)
GET /api/v1/admin/exports/users.csv          the filters of GET /users                    operator
GET /api/v1/admin/exports/exams.csv          (status)                                     operator
GET /api/v1/admin/exports/exams/{id}/results.csv                                          operator
GET /api/v1/admin/exports/events.csv         the filters of GET /events                   operator
GET /api/v1/admin/exports/requests.csv       (subject, path, minStatus)                   operator

Exports are bounded: ``X-Row-Count`` says how many rows there are and ``X-Truncated: true`` that more exist.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response

from codeleaf.common.clock import iso
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.pagination import clamp_limit, decode_cursor, encode_cursor
from codeleaf.contracts.identity import UserFilter
from codeleaf.services.admin.api.guard import AdminGuard
from codeleaf.services.admin.api.users_router import user_filter
from codeleaf.services.admin.api.wire import parse_optional_moment, to_wire
from codeleaf.services.admin.application.events import EventStream
from codeleaf.services.admin.application.exports import Export, Exporter
from codeleaf.services.admin.application.pulse import PulseBoard
from codeleaf.services.admin.domain.model import AdminActor
from codeleaf.services.admin.domain.stream import MAX_SHOWN, EventQuestion, Position
from codeleaf.services.admin.domain.timeline import parse_moment


def event_question(source: str = "", actor: str = "", action: str = "", target: str = "", outcome: str = "",
                   since: str = "", until: str = "") -> EventQuestion:
    actor = actor.strip()[:254]
    return EventQuestion(source=source.strip(), actor=actor.lower() if "@" in actor else actor,
                         action=action.strip()[:80], target=target.strip()[:200], outcome=outcome.strip(),
                         since=parse_optional_moment("since", since), until=parse_optional_moment("until", until))


def position_of(cursor: str | None) -> Position:
    if not cursor:
        return Position()
    values = decode_cursor(cursor) or {}
    before, shown = parse_moment(values.get("before")), values.get("shown")
    if before is None or not isinstance(shown, list) or len(shown) > MAX_SHOWN \
            or not all(isinstance(i, str) and len(i) <= 80 for i in shown):
        raise ValidationFailed("Invalid cursor")
    return Position(before, tuple(shown))


def csv_response(export: Export) -> Response:
    return Response(export.text.encode("utf-8"), media_type="text/csv; charset=utf-8", headers={
        "Content-Disposition": f'attachment; filename="{export.filename}"', "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff", "X-Row-Count": str(export.rows),
        "X-Truncated": "true" if export.truncated else "false"})


def build_insight_router(pulse: PulseBoard, events: EventStream, exports: Exporter, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin", tags=["admin"])
    viewer = [Depends(guard.viewer)]

    @router.get("/pulse", dependencies=viewer)
    def read_pulse() -> dict[str, Any]:
        return to_wire(pulse.read())

    @router.get("/events", dependencies=viewer)
    def list_events(question: Annotated[EventQuestion, Depends(event_question)], cursor: str | None = None,
                    limit: int | None = None) -> dict[str, Any]:
        page = events.page(question, position=position_of(cursor),
                           limit=clamp_limit(limit, default=50, maximum=200))
        return {"items": to_wire(page.items), "nextCursor": encode_cursor(
            {"before": iso(page.next.before), "shown": list(page.next.shown)}) if page.next else None}

    _add_export_routes(router, exports, guard)
    return router


def _add_export_routes(router: APIRouter, exports: Exporter, guard: AdminGuard) -> None:
    Operator = Annotated[AdminActor, Depends(guard.operator)]

    @router.get("/exports/users.csv")
    def users_csv(actor: Operator, filters: Annotated[UserFilter, Depends(user_filter)], q: str = "",
                  status: str = "", sort: str = "newest") -> Response:
        return csv_response(exports.users(actor, query=q[:80], status=status, filters=filters, sort=sort))

    @router.get("/exports/exams.csv")
    def exams_csv(actor: Operator, status: str = "") -> Response:
        return csv_response(exports.exams(actor, status=status[:40]))

    @router.get("/exports/exams/{room_id}/results.csv")
    def exam_results_csv(room_id: str, actor: Operator) -> Response:
        return csv_response(exports.exam_results(actor, room_id))

    @router.get("/exports/events.csv")
    def events_csv(actor: Operator, question: Annotated[EventQuestion, Depends(event_question)]) -> Response:
        return csv_response(exports.events(actor, question))

    @router.get("/exports/requests.csv")
    def requests_csv(actor: Operator, subject: str = "", path: str = "",
                     min_status: int | None = Query(None, alias="minStatus", ge=100, le=599)) -> Response:
        return csv_response(exports.requests(actor, subject=subject[:120], path=path[:300], min_status=min_status))
