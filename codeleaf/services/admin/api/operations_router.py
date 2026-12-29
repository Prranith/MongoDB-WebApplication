"""Platform-wide console sections.

GET   /api/v1/admin/overview      live dashboard (window seconds), incl. the request timeline and instances
GET   /api/v1/admin/instances     this process and every warm instance: CPU, memory, uptime, requests
GET   /api/v1/admin/rate-limits   rules, defaults, load settings, current load and effective rules, who was blocked
PATCH /api/v1/admin/rate-limits   {"enabled"?: bool, "rules"?: {name: {burst, every} | null},
                                   "adaptive"?: {setting: value | null} | null}   (null: back to the default)
GET   /api/v1/admin/requests      request log (limit, cursor, subject, path, minStatus); rows carry ``error``, ``user``;
                                  from minStatus 500 on without refusals by a switch or maintenance
GET   /api/v1/admin/requests/summary   totals, latency, routes, timeline (window seconds)
GET   /api/v1/admin/requests/failures  failed requests by caller and by route (hours: 1, 6, 24, 72, 168)
GET   /api/v1/admin/services      database, enabled services, integrations, deployment
GET   /api/v1/admin/audit         admin audit trail + recent sign-in events
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Request

from codeleaf.common.pagination import clamp_limit
from codeleaf.services.admin.api.guard import AdminGuard
from codeleaf.services.admin.api.schemas import AuditEntryOut, AuditOut, RateLimitsPatchIn, TimePageOut
from codeleaf.services.admin.api.wire import enabled_services, parse_keyset, to_wire
from codeleaf.services.admin.application.operations import InstanceReport, OverviewService, RateLimitAdministration
from codeleaf.services.admin.application.requests import RequestExplorer
from codeleaf.services.admin.application.system import AuditTrail, SystemStatus
from codeleaf.services.admin.domain.model import AdminActor


def build_operations_router(overview: OverviewService, rate_limits: RateLimitAdministration,
                            requests: RequestExplorer, status: SystemStatus, audit: AuditTrail,
                            instances: InstanceReport, guard: AdminGuard) -> APIRouter:
    """Composes the route groups; each group gets only the use cases its routes call."""
    router = APIRouter(prefix="/api/v1/admin", tags=["admin"])
    viewer = [Depends(guard.viewer)]
    _add_dashboard_routes(router, overview, instances, viewer)
    _add_rate_limit_routes(router, rate_limits, guard, viewer)
    _add_request_routes(router, requests, viewer)
    _add_system_routes(router, status, audit, viewer)
    return router


def _add_dashboard_routes(router: APIRouter, overview: OverviewService, instances: InstanceReport,
                          viewer: list) -> None:
    @router.get("/overview", dependencies=viewer)
    def live_overview(request: Request, window: int = Query(900, ge=60, le=86400)) -> dict[str, Any]:
        return to_wire(overview.overview(window, enabled_services(request)))

    @router.get("/instances", dependencies=viewer)
    def process_instances() -> dict[str, Any]:
        return to_wire(instances.report())


def _add_rate_limit_routes(router: APIRouter, rate_limits: RateLimitAdministration, guard: AdminGuard,
                           viewer: list) -> None:
    Operator = Annotated[AdminActor, Depends(guard.operator)]

    @router.get("/rate-limits", dependencies=viewer)
    def rate_limit_settings() -> dict[str, Any]:
        return to_wire(rate_limits.view())

    @router.patch("/rate-limits")
    def update_rate_limits(body: RateLimitsPatchIn, actor: Operator) -> dict[str, Any]:
        return to_wire(rate_limits.update(actor, enabled=body.enabled, rules=body.rule_changes(),
                                          adaptive=body.adaptive_changes()))


def _add_request_routes(router: APIRouter, requests: RequestExplorer, viewer: list) -> None:
    @router.get("/requests", response_model=TimePageOut, dependencies=viewer)
    def request_log(limit: int | None = None, before: str | None = None, cursor: str | None = None,
                    subject: str = "", path: str = "",
                    min_status: int | None = Query(None, alias="minStatus", ge=100, le=599)) -> TimePageOut:
        moment, row_id = parse_keyset(before, cursor)
        page = requests.recent(limit=clamp_limit(limit, default=100, maximum=500), before=moment,
                               before_id=row_id, subject=subject[:120], path=path[:300], min_status=min_status)
        return TimePageOut.of(page)

    @router.get("/requests/summary", dependencies=viewer)
    def request_summary(window: int = Query(3600, ge=60, le=7 * 86400)) -> dict[str, Any]:
        return to_wire(requests.summary(window))

    @router.get("/requests/failures", dependencies=viewer)
    def request_failures(hours: int = 24) -> dict[str, Any]:
        return to_wire(requests.failures(hours))


def _add_system_routes(router: APIRouter, status: SystemStatus, audit: AuditTrail, viewer: list) -> None:
    @router.get("/services", dependencies=viewer)
    def system_services(request: Request) -> dict[str, Any]:
        return to_wire(status.report(enabled_services(request)))

    @router.get("/audit", response_model=AuditOut, dependencies=viewer)
    def audit_trail(limit: int | None = None) -> AuditOut:
        view = audit.recent(clamp_limit(limit, default=200, maximum=500))
        return AuditOut(admin=[AuditEntryOut.of(e) for e in view.admin],
                        auth=to_wire(view.auth) if view.auth is not None else None)
