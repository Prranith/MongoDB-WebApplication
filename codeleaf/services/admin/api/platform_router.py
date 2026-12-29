"""The platform's live switches (needs the platform_controls service).

GET    /api/v1/admin/platform                 every feature switch, maintenance and the announcement
PUT    /api/v1/admin/platform/features/{key}  {"enabled", "message"?}                          super admin
PUT    /api/v1/admin/platform/maintenance     {"enabled", "message"?, "includeRunning"?}       super admin
PUT    /api/v1/admin/platform/announcement    {"text", "level"?, "startsAt"?, "endsAt"?}       operator
DELETE /api/v1/admin/platform/announcement    take the announcement down                       operator

Every change answers with the same body as the GET.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends

from codeleaf.services.admin.api.control_schemas import AnnouncementIn, FeatureIn, MaintenanceIn
from codeleaf.services.admin.api.guard import AdminGuard
from codeleaf.services.admin.api.wire import to_wire
from codeleaf.services.admin.application.platform import PlatformAdministration
from codeleaf.services.admin.domain.model import AdminActor


def build_platform_router(platform: PlatformAdministration, guard: AdminGuard) -> APIRouter:
    router = APIRouter(prefix="/api/v1/admin/platform", tags=["admin"])
    Operator = Annotated[AdminActor, Depends(guard.operator)]
    SuperAdmin = Annotated[AdminActor, Depends(guard.super_admin)]

    @router.get("", dependencies=[Depends(guard.viewer)])
    def switches() -> dict[str, Any]:
        return to_wire(platform.view())

    @router.put("/features/{key}")
    def set_feature(key: str, body: FeatureIn, actor: SuperAdmin) -> dict[str, Any]:
        return to_wire(platform.set_feature(actor, key[:60], enabled=body.enabled, message=body.message))

    @router.put("/maintenance")
    def set_maintenance(body: MaintenanceIn, actor: SuperAdmin) -> dict[str, Any]:
        return to_wire(platform.set_maintenance(actor, enabled=body.enabled, message=body.message,
                                                include_running=body.include_running))

    @router.put("/announcement")
    def set_announcement(body: AnnouncementIn, actor: Operator) -> dict[str, Any]:
        return to_wire(platform.set_announcement(actor, text=body.text, level=body.level, starts_at=body.starts_at,
                                                 ends_at=body.ends_at))

    @router.delete("/announcement")
    def clear_announcement(actor: Operator) -> dict[str, Any]:
        return to_wire(platform.clear_announcement(actor))

    return router
