"""Wires the web service into the platform.

Provides: nothing. Requires: nothing. The platform mounts its router last,
so it only sees paths no API route claimed.
"""

from __future__ import annotations

from fastapi import APIRouter

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.logging import get_logger
from codeleaf.services.web.api.router import build_router
from codeleaf.services.web.application.service import WebService
from codeleaf.services.web.config import WebConfig
from codeleaf.services.web.infrastructure.filesystem import LocalStaticFiles

log = get_logger(__name__)


class Module(ServiceModule):
    name = "web"

    def __init__(self) -> None:
        self._service: WebService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = WebConfig.from_env(ctx.env)
        if not config.root.is_dir():
            log.warning("web_root_missing", root=str(config.root))
        self._service = WebService(LocalStaticFiles(config.root))

    def routers(self, ctx: ServiceContext) -> list[APIRouter]:
        return [build_router(self._service)]
