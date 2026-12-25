"""Try providers in order within one shared time budget (Chain of Responsibility).

The whole request must finish inside the serverless limit, so providers share
``total_budget`` seconds: a provider is skipped when under 5 s remain, and a
provider that is not last may use at most ``remaining - 12`` seconds (capped at
``per_call_timeout``) so the next one still has time.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.services.assistant.application.ports import AIProvider
from codeleaf.services.assistant.application.throttle import Throttle
from codeleaf.services.assistant.domain.errors import (
    AllProvidersUnavailable,
    NoProviderConfigured,
    ProviderError,
    ProviderHttpError,
    ProviderRejected,
)

log = get_logger(__name__)

MIN_REMAINING = 5.0
RESERVE_FOR_NEXT = 12.0
MIN_CALL_TIMEOUT = 5.0


@dataclass(frozen=True)
class Completion:
    provider: str
    text: str


class FallbackChain:
    def __init__(self, providers: Sequence[AIProvider], *, throttle: Throttle, clock: Clock,
                 total_budget: float, per_call_timeout: float) -> None:
        self._providers = tuple(providers)
        self._throttle = throttle
        self._clock = clock
        self._budget = total_budget
        self._per_call = per_call_timeout

    def complete(self, prompt: str) -> Completion:
        if not self._providers:
            raise NoProviderConfigured()
        started = self._clock.monotonic()
        attempts: list[str] = []
        last_error: ProviderError | None = None
        for position, provider in enumerate(self._providers):
            remaining = self._budget - (self._clock.monotonic() - started)
            if remaining < MIN_REMAINING:
                attempts.append(f"{provider.name}: skipped, out of time")
                last_error = None
                continue
            timeout = self._timeout_for(remaining, is_last=position == len(self._providers) - 1)
            try:
                with self._throttle.slot(provider.name, timeout=timeout):
                    text = provider.complete(prompt, timeout=timeout)
                return Completion(provider.name, text)
            except ProviderError as error:
                attempts.append(error.describe())
                last_error = error
                log.warning("ai_provider_failed", provider=provider.name, reason=error.reason)
        if isinstance(last_error, ProviderHttpError):
            raise ProviderRejected(attempts)
        raise AllProvidersUnavailable(attempts)

    def _timeout_for(self, remaining: float, *, is_last: bool) -> float:
        timeout = remaining if is_last else min(remaining - RESERVE_FOR_NEXT, self._per_call)
        return max(MIN_CALL_TIMEOUT, timeout)
