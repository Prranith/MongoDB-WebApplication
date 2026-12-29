"""Wires the platform controls into the platform.

Provides: ``PlatformControls`` (the admin console changes switches through it) and
          ``RequestGate`` (the app installs it as middleware in front of every route).
Uses:     ``PrincipalResolver``, ``ExamDirectory``, ``MeetingAdmin`` when present, only to let
          people who are already in a room back in while joining is paused.
"""

from __future__ import annotations

from codeleaf.common.http.edge_cache import LIVE_STATUS, EdgeCacheRule
from codeleaf.common.http.request_gate import RequestGate
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.live_settings import LiveSettings
from codeleaf.common.security import PrincipalResolver
from codeleaf.contracts.exam import ExamDirectory
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.contracts.platform import PlatformControls
from codeleaf.services.platform_controls.api.gate import PlatformGate
from codeleaf.services.platform_controls.api.router import build_router
from codeleaf.services.platform_controls.application.controls import ControlPanel
from codeleaf.services.platform_controls.application.enforcement import Enforcement
from codeleaf.services.platform_controls.config import PlatformControlsConfig
from codeleaf.services.platform_controls.infrastructure.seats import RoomSeats


class Module(ServiceModule):
    name = "platform_controls"
    provides = (PlatformControls, RequestGate)
    optional = (PrincipalResolver, ExamDirectory, MeetingAdmin)

    def __init__(self) -> None:
        self._panel: ControlPanel | None = None

    def register(self, ctx: ServiceContext) -> None:
        config, container = PlatformControlsConfig(), ctx.container
        # The panel keeps the parsed state for ``refresh_seconds``; the store below it always reads.
        settings = LiveSettings(ctx.mongo.database(config.database)[config.collection], config.document,
                                refresh_seconds=0, clock=ctx.clock)
        self._panel = ControlPanel(settings, ctx.clock, refresh_seconds=config.refresh_seconds)
        enforcement = Enforcement(RoomSeats(container.lazy(ExamDirectory), container.lazy(MeetingAdmin)))
        container.provide(PlatformControls, self._panel)
        container.provide(RequestGate, PlatformGate(self._panel, enforcement, container.lazy(PrincipalResolver),
                                                    ctx.settings.session_cookie_name))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._panel)]

    def edge_cache(self):
        return (EdgeCacheRule(r"/api/v1/platform/status", LIVE_STATUS),)
