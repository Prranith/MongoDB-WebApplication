"""Wires the assistant service into the platform.

Provides: nothing to other services. Requires: nothing.
Optional: an ``httpx.BaseTransport`` (egress proxy or test double) for upstream calls.
"""

from __future__ import annotations

import httpx

from codeleaf.common.ids import short_hex
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.logging import get_logger
from codeleaf.common.ratelimit import RateRule
from codeleaf.services.assistant.api.router import REVIEW_RULE, TURN_RULE, build_router
from codeleaf.services.assistant.application.fallback import FallbackChain
from codeleaf.services.assistant.application.providers import selected_names
from codeleaf.services.assistant.application.service import ReviewService
from codeleaf.services.assistant.application.throttle import Throttle
from codeleaf.services.assistant.application.turns import TurnService
from codeleaf.services.assistant.config import AssistantConfig
from codeleaf.services.assistant.domain.parsing import ReviewParser
from codeleaf.services.assistant.domain.prompt import PromptBuilder, TurnPromptBuilder
from codeleaf.services.assistant.infrastructure.catalog import OverridableTransport, default_catalog

log = get_logger(__name__)


class Module(ServiceModule):
    name = "assistant"
    optional = (httpx.BaseTransport,)

    def __init__(self) -> None:
        self._service: ReviewService | None = None
        self._turns: TurnService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = AssistantConfig.from_env(ctx.env)
        client = httpx.Client(transport=OverridableTransport(ctx.container.lazy(httpx.BaseTransport)),
                              headers={"Content-Type": "application/json"})
        providers = default_catalog(config, client).build(selected_names(config.provider, config.fallbacks))
        log.info("ai_providers_configured", providers=[p.name for p in providers])
        chain = FallbackChain(
            providers,
            throttle=Throttle(max_concurrent=config.max_concurrent, min_interval=config.min_interval_seconds,
                              clock=ctx.clock),
            clock=ctx.clock,
            total_budget=config.total_budget_seconds,
            per_call_timeout=config.timeout_seconds,
        )
        self._service = ReviewService(chain, PromptBuilder(boundary=lambda: short_hex(16)), ReviewParser())
        self._turns = TurnService(chain, TurnPromptBuilder(boundary=lambda: short_hex(16)))
        ctx.rate_limiter.define(REVIEW_RULE, RateRule(burst=3, every=20, description="AI code reviews"))
        ctx.rate_limiter.define(TURN_RULE, RateRule(burst=5, every=12, description="AI assistant messages"))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._service, self._turns, ctx.rate_limiter)]
