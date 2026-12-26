"""Wires the SQL playground into the platform.

Provides: SqlQueryEngine (the playground API, exams and grading use it).
Requires: DatasetCatalog (default practice tables).
"""

from __future__ import annotations

from codeleaf.common.http.edge_cache import BUNDLED_DATA, EdgeCacheRule
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.contracts.query_engines import SqlQueryEngine
from codeleaf.services.sql_playground.api.router import RATE_RULE, build_router
from codeleaf.services.sql_playground.application.engine import SqlPlaygroundEngine
from codeleaf.services.sql_playground.application.service import SqlPlaygroundService
from codeleaf.services.sql_playground.config import SqlPlaygroundConfig
from codeleaf.services.sql_playground.domain.dialect import DialectNormalizer
from codeleaf.services.sql_playground.domain.tables import SandboxLimits, TableInputParser
from codeleaf.services.sql_playground.domain.validation import ScriptValidator
from codeleaf.services.sql_playground.infrastructure.functions import FunctionRegistry
from codeleaf.services.sql_playground.infrastructure.gate import SemaphoreGate
from codeleaf.services.sql_playground.infrastructure.sqlite_sandbox import SqliteSandboxFactory


def build_engine(config: SqlPlaygroundConfig, ctx: ServiceContext,
                 limits: SandboxLimits | None = None) -> SqlPlaygroundEngine:
    limits = limits or SandboxLimits()
    return SqlPlaygroundEngine(
        validator=ScriptValidator(max_chars=config.max_query_chars),
        dialect=DialectNormalizer(),
        tables=TableInputParser(limits),
        sandboxes=SqliteSandboxFactory(FunctionRegistry.mysql_compatible(), limits, config.query_timeout_seconds),
        gate=SemaphoreGate(config.concurrency, config.queue_timeout_seconds),
        clock=ctx.clock,
        limits=limits,
        timeout_seconds=config.query_timeout_seconds,
    )


class Module(ServiceModule):
    name = "sql_playground"
    provides = (SqlQueryEngine,)
    requires = (DatasetCatalog,)

    def __init__(self) -> None:
        self._service: SqlPlaygroundService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = SqlPlaygroundConfig.from_env(ctx.env)
        limits = SandboxLimits()
        engine = build_engine(config, ctx, limits)
        ctx.container.provide(SqlQueryEngine, engine)
        self._service = SqlPlaygroundService(catalog=ctx.container.resolve(DatasetCatalog), engine=engine,
                                             tables=TableInputParser(limits))
        ctx.rate_limiter.define(RATE_RULE, RateRule(burst=8, every=4, description="Playground queries (Mongo and SQL)"))

    def edge_cache(self) -> tuple[EdgeCacheRule, ...]:
        return (EdgeCacheRule(r"/api/v1/sql/tables", BUNDLED_DATA),)

    def routers(self, ctx: ServiceContext):
        return [build_router(self._service, ctx.rate_limiter)]
