"""Wires the room registry into the platform.

Provides: RoomIdRegistry (room-owning services register a RoomDirectory with it).
Listens:  nothing.
"""

from __future__ import annotations

from datetime import timedelta

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.room_ids import RoomIdRegistry
from codeleaf.services.room_registry.api.router import LOOKUP_RULE, RESERVE_RULE, build_router
from codeleaf.services.room_registry.application.service import RoomRegistryService
from codeleaf.services.room_registry.config import RoomRegistryConfig
from codeleaf.services.room_registry.domain.model import SecureRoomNumbers
from codeleaf.services.room_registry.infrastructure.mongo_holds import MongoHoldStore


class Module(ServiceModule):
    name = "room_registry"
    provides = (RoomIdRegistry,)

    def __init__(self) -> None:
        self._service: RoomRegistryService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = RoomRegistryConfig.from_env(ctx.env)
        self._service = RoomRegistryService(
            MongoHoldStore(ctx.mongo.database(config.database)), SecureRoomNumbers(), ctx.clock,
            reservation_ttl=timedelta(minutes=config.reservation_minutes), max_attempts=config.max_attempts)
        ctx.container.provide(RoomIdRegistry, self._service)
        ctx.rate_limiter.define(RESERVE_RULE, RateRule(burst=10, every=6, description="Room number reservations"))
        ctx.rate_limiter.define(LOOKUP_RULE, RateRule(burst=30, every=2, description="Room number lookups"))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._service, ctx.rate_limiter)]
