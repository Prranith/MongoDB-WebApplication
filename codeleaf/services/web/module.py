"""Wires the web service into the platform.

Provides: nothing. Requires: nothing. Optional: RoomIdRegistry, so ``/j/<room>``
invite links open the right join screen. The platform mounts its router last,
so it only sees paths no API route claimed.
"""

from __future__ import annotations

from fastapi import APIRouter

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.logging import get_logger
from codeleaf.contracts.room_ids import RoomIdRegistry
from codeleaf.services.web.api.router import build_router
from codeleaf.services.web.application.service import WebService
from codeleaf.services.web.application.site import SiteCache
from codeleaf.services.web.config import WebConfig
from codeleaf.services.web.infrastructure.filesystem import LocalStaticFiles

log = get_logger(__name__)


class Module(ServiceModule):
    name = "web"
    optional = (RoomIdRegistry,)

    def __init__(self) -> None:
        self._service: WebService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = WebConfig.from_env(ctx.env)
        if not config.root.is_dir():
            log.warning("web_root_missing", root=str(config.root))
        rooms = ctx.container.lazy(RoomIdRegistry)

        def kind_of(room_id: str):
            registry = rooms()
            return registry.kind_of(room_id) if registry else None

        files = LocalStaticFiles(config.root)
        self._service = WebService(files, kind_of=kind_of, site=SiteCache(files, config.derived_dir))

    def routers(self, ctx: ServiceContext) -> list[APIRouter]:
        return [build_router(self._service)]
