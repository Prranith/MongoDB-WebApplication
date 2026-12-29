"""Wires the jobs service into the platform.

Provides: JobQueue, JobHandlerRegistry, JobsAdmin.
Requires: nothing.
"""

from __future__ import annotations

import os
import socket

from codeleaf.common.ids import short_hex
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.live_settings import LiveSettings
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.jobs import JobHandlerRegistry, JobQueue, JobsAdmin
from codeleaf.services.jobs.api.router import POLL_RATE_RULE, build_router
from codeleaf.services.jobs.application.admin_service import JobsAdminService
from codeleaf.services.jobs.application.drainer import Drainer, WorkerTokens
from codeleaf.services.jobs.application.execution import HandlerExecutor
from codeleaf.services.jobs.application.inline import InlineRunner
from codeleaf.services.jobs.application.pulse import QueuePulse, WaitEstimator
from codeleaf.services.jobs.application.queue_service import JobQueueService
from codeleaf.services.jobs.application.registry import HandlerRegistry
from codeleaf.services.jobs.application.runner import JobRunner
from codeleaf.services.jobs.application.settings_service import QueueSettingsService
from codeleaf.services.jobs.config import JobsConfig
from codeleaf.services.jobs.domain.model import JobIdGenerator
from codeleaf.services.jobs.infrastructure.mongo_locks import MongoSerialLocks
from codeleaf.services.jobs.infrastructure.mongo_repository import open_job_stores
from codeleaf.services.jobs.infrastructure.settings_store import LiveSettingsStore

SETTINGS_DOC_ID = "queue"


class Module(ServiceModule):
    name = "jobs"
    provides = (JobQueue, JobHandlerRegistry, JobsAdmin)

    def __init__(self) -> None:
        self._config: JobsConfig | None = None
        self._queue: JobQueueService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = self._config = JobsConfig.from_env(ctx.env)
        db = ctx.mongo.database(config.database)
        stores = open_job_stores(db["jobs"])
        repository = stores.store
        registry = HandlerRegistry()
        settings = QueueSettingsService(
            LiveSettingsStore(LiveSettings(db["settings"], SETTINGS_DOC_ID,
                                           refresh_seconds=config.settings_refresh_seconds, clock=ctx.clock)),
            config.defaults, start_window_seconds=config.start_window_seconds)
        executor = HandlerExecutor(registry)
        ids = JobIdGenerator(ctx.clock)
        runner = JobRunner(repository, MongoSerialLocks(db["locks"]), executor, ctx.clock)
        drainer = Drainer(repository, runner, settings, ctx.clock, WorkerTokens(_instance_id()),
                          enabled=config.run_jobs)
        pulse = QueuePulse(stores.activity, settings, ctx.clock)
        self._queue = JobQueueService(repository, drainer, InlineRunner(executor, ids, ctx.clock), settings,
                                      registry, ids, ctx.clock, estimator=WaitEstimator(pulse))
        admin = JobsAdminService(repository, stores.stats, stores.admin, settings, registry, ctx.clock,
                                 drainer=drainer)

        ctx.container.provide(JobHandlerRegistry, registry)
        ctx.container.provide(JobQueue, self._queue)
        ctx.container.provide(JobsAdmin, admin)
        ctx.rate_limiter.observe(pulse)  # the busier the queue, the less room the adaptive limits give
        ctx.rate_limiter.define(POLL_RATE_RULE, RateRule(burst=60, every=0.5, description="Job status polls"))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._queue, ctx.rate_limiter, drain_secret=self._config.drain_secret,
                             drain_seconds=self._config.start_window_seconds)]


def _instance_id() -> str:
    return f"{socket.gethostname()}-{os.getpid()}-{short_hex(6)}"
