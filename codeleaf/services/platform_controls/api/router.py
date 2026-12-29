"""Public platform status.

GET /api/v1/platform/status   maintenance, the announcement and every feature that is off, with its message

The same for every visitor and shared at the CDN for a few seconds, so
polling it costs next to nothing.
"""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter

from codeleaf.common.http.schema import ApiModel
from codeleaf.services.platform_controls.application.controls import ControlPanel


class MaintenanceOut(ApiModel):
    enabled: bool
    include_running: bool
    message: str


class AnnouncementOut(ApiModel):
    id: str
    text: str
    level: str
    starts_at: datetime | None = None
    ends_at: datetime | None = None


class DisabledFeatureOut(ApiModel):
    feature: str
    label: str
    group: str
    message: str


class PlatformStatusOut(ApiModel):
    status: str
    maintenance: MaintenanceOut
    announcement: AnnouncementOut | None = None
    disabled_features: list[DisabledFeatureOut]
    as_of: datetime


def build_router(panel: ControlPanel) -> APIRouter:
    router = APIRouter(prefix="/api/v1/platform", tags=["platform"])

    @router.get("/status", response_model=PlatformStatusOut)
    def status() -> PlatformStatusOut:
        return PlatformStatusOut.model_validate(panel.status())

    return router
