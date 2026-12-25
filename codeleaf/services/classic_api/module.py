"""Wires the classic API into the platform.

Provides: nothing. Requires: nothing in-process: every classic route reaches
the other services through their public ``/api/v1`` routes (see
:mod:`codeleaf.services.classic_api.gateway`). Remove ``classic_api`` from
``DEFAULT_SERVICES`` and the classic browser app loses its API, nothing else.
"""

from __future__ import annotations

from fastapi import APIRouter

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.services.classic_api.routes import build_routers


class Module(ServiceModule):
    name = "classic_api"

    def register(self, ctx: ServiceContext) -> None:
        """Nothing to build: the routes are stateless translations."""

    def routers(self, ctx: ServiceContext) -> list[APIRouter]:
        return build_routers()
