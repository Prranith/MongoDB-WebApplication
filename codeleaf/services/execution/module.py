"""Wires the execution service into the platform.

Provides: CodeExecutor.
Requires: JobQueue, JobHandlerRegistry.
Publishes: CodeExecuted.
Job kinds: execution.run.
"""

from __future__ import annotations

import sys

from codeleaf.common.cache import TTLCache
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.execution import CodeExecutor
from codeleaf.contracts.jobs import JobHandlerRegistry, JobQueue
from codeleaf.services.execution.api.router import RATE_RULE, WARMUP_RULE, build_router
from codeleaf.services.execution.application.executor import ExecutionPolicy, SandboxExecutor
from codeleaf.services.execution.application.health import HealthService
from codeleaf.services.execution.application.prechecks import DEFAULT_PRECHECKS
from codeleaf.services.execution.application.runs import RUN_JOB_KIND, PlaygroundRuns
from codeleaf.services.execution.config import ExecutionConfig
from codeleaf.services.execution.infrastructure.runtime_manager import RuntimeManager


class Module(ServiceModule):
    name = "execution"
    provides = (CodeExecutor,)
    requires = (JobQueue, JobHandlerRegistry)

    def __init__(self) -> None:
        self._config: ExecutionConfig | None = None
        self._runtimes: RuntimeManager | None = None
        self._executor: SandboxExecutor | None = None
        self._runs: PlaygroundRuns | None = None
        self._health: HealthService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = self._config = ExecutionConfig.from_env(ctx.env)
        runtimes = self._runtimes = RuntimeManager(config)
        self._executor = SandboxExecutor(
            runtimes.registry, admission=runtimes.admission, warmup=runtimes.warmup, events=ctx.events,
            prechecks=DEFAULT_PRECHECKS,
            policy=ExecutionPolicy(enabled=config.enabled, limits=config.limits,
                                   batch_budget_seconds=config.batch_budget_seconds, prewarm=config.prewarm))
        ctx.container.provide(CodeExecutor, self._executor)
        self._runs = PlaygroundRuns(ctx.container.resolve(JobQueue), self._executor,
                                    wait_seconds=config.job_wait_seconds)
        self._health = HealthService(self._executor, runtimes.trusted,
                                     cache=TTLCache(config.health_cache_seconds, max_entries=64, clock=ctx.clock),
                                     is_linux=sys.platform == "linux")
        ctx.rate_limiter.define(RATE_RULE, RateRule(burst=5, every=6, description="Playground code runs"))
        ctx.rate_limiter.define(WARMUP_RULE, RateRule(burst=5, every=20, description="Playground runtime warm-ups"))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._runs, self._executor, self._health, ctx.rate_limiter)]

    def start(self, ctx: ServiceContext) -> None:
        ctx.container.resolve(JobHandlerRegistry).register(RUN_JOB_KIND, self._runs.handle)
        if ctx.settings.prewarm_runtimes:
            self._executor.prewarm()
