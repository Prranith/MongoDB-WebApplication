"""Wires the analytics service into the platform.

Provides: nothing to other services (it only listens).
Listens:  MongoQueryExecuted, CollectionSchemaViewed.
"""

from __future__ import annotations

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.events import CollectionSchemaViewed, MongoQueryExecuted
from codeleaf.services.analytics.api.router import RATE_RULE, build_router
from codeleaf.services.analytics.application.ports import AnalyticsStore
from codeleaf.services.analytics.application.service import AnalyticsService
from codeleaf.services.analytics.config import AnalyticsConfig
from codeleaf.services.analytics.infrastructure.background import BackgroundRunner


class Module(ServiceModule):
    name = "analytics"

    def __init__(self) -> None:
        self._service: AnalyticsService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = AnalyticsConfig.from_env(ctx.env)
        self._service = AnalyticsService(
            _store(config, ctx), ctx.clock, active_window_seconds=config.active_window_seconds,
            background=None if ctx.settings.is_test else BackgroundRunner())
        ctx.rate_limiter.define(RATE_RULE, RateRule(burst=20, every=3, description="Analytics pings"))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._service, ctx.rate_limiter)]

    def start(self, ctx: ServiceContext) -> None:
        ctx.events.subscribe(MongoQueryExecuted, self._service.on_query_executed)
        ctx.events.subscribe(CollectionSchemaViewed, self._service.on_schema_viewed)


def _store(config: AnalyticsConfig, ctx: ServiceContext) -> AnalyticsStore:
    """Factory: Upstash when configured, otherwise MongoDB."""
    if config.uses_upstash:
        from codeleaf.services.analytics.infrastructure.upstash_store import UpstashAnalyticsStore

        return UpstashAnalyticsStore(config.upstash_url, config.upstash_token)
    from codeleaf.services.analytics.infrastructure.mongo_store import MongoAnalyticsStore, prepare_analytics

    return MongoAnalyticsStore(prepare_analytics(ctx.mongo.database(config.database)))
