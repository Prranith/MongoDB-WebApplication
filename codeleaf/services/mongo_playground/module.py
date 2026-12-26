"""Wires the mongo playground into the platform.

Provides:  MongoQueryEngine (the playground API, exams and grading use it).
Requires:  DatasetCatalog (practice collections).
Publishes: MongoQueryExecuted, CollectionSchemaViewed.
"""

from __future__ import annotations

from codeleaf.common.http.edge_cache import BUNDLED_DATA, EdgeCacheRule
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.datasets import DatasetCatalog
from codeleaf.contracts.query_engines import MongoQueryEngine
from codeleaf.services.mongo_playground.api.router import RATE_RULE, build_router
from codeleaf.services.mongo_playground.application.engine import EngineLimits, MongoPlaygroundEngine
from codeleaf.services.mongo_playground.application.interpreter import QueryInterpreter
from codeleaf.services.mongo_playground.application.operations.cursor import CursorModifierRegistry
from codeleaf.services.mongo_playground.application.operations.registry import OperationRegistry
from codeleaf.services.mongo_playground.application.service import MongoPlaygroundService
from codeleaf.services.mongo_playground.config import MongoPlaygroundConfig
from codeleaf.services.mongo_playground.domain.constructors import ConstructorRegistry
from codeleaf.services.mongo_playground.domain.model import CustomCollectionLimits
from codeleaf.services.mongo_playground.domain.parser import QueryParser
from codeleaf.services.mongo_playground.domain.policies import ForbiddenOperatorPolicy, PolicyChain, RegexSafetyPolicy
from codeleaf.services.mongo_playground.infrastructure.executor import ThreadedQueryExecutor
from codeleaf.services.mongo_playground.infrastructure.mongomock_extensions import install_mongomock_extensions
from codeleaf.services.mongo_playground.infrastructure.sandbox import MongomockSandboxFactory
from codeleaf.services.mongo_playground.infrastructure.snippets_file import JsonSnippetSource


def build_engine(config: MongoPlaygroundConfig, ctx: ServiceContext) -> MongoPlaygroundEngine:
    return MongoPlaygroundEngine(
        parser=QueryParser(ConstructorRegistry.default(), now=ctx.clock.now),
        policies=PolicyChain([ForbiddenOperatorPolicy(), RegexSafetyPolicy()]),
        interpreter=QueryInterpreter(OperationRegistry.default(), CursorModifierRegistry.default()),
        sandboxes=MongomockSandboxFactory(),
        executor=ThreadedQueryExecutor(config.concurrency, config.queue_timeout_seconds),
        clock=ctx.clock,
        limits=EngineLimits(max_query_chars=config.max_query_chars, timeout_seconds=config.query_timeout_seconds),
    )


class Module(ServiceModule):
    name = "mongo_playground"
    provides = (MongoQueryEngine,)
    requires = (DatasetCatalog,)

    def __init__(self) -> None:
        self._service: MongoPlaygroundService | None = None

    def register(self, ctx: ServiceContext) -> None:
        install_mongomock_extensions()
        config = MongoPlaygroundConfig.from_env(ctx.env)
        engine = build_engine(config, ctx)
        ctx.container.provide(MongoQueryEngine, engine)
        self._service = MongoPlaygroundService(
            catalog=ctx.container.resolve(DatasetCatalog), engine=engine, events=ctx.events,
            snippets=JsonSnippetSource(config.snippets_file),
            custom_limits=CustomCollectionLimits(config.max_custom_collections, config.max_custom_documents),
            schema_sample_size=config.schema_sample_size)
        ctx.rate_limiter.define(RATE_RULE, RateRule(burst=8, every=4, description="Playground queries (Mongo and SQL)"))

    def edge_cache(self) -> tuple[EdgeCacheRule, ...]:
        # The practice collections are bundled data, the same for everyone. Schema views stay
        # uncached: each one is counted by analytics (CollectionSchemaViewed).
        return (EdgeCacheRule(r"/api/v1/mongo/(collections|snippets)", BUNDLED_DATA),
                EdgeCacheRule(r"/api/v1/mongo/collections/[^/]+/sample", BUNDLED_DATA))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._service, ctx.rate_limiter)]
