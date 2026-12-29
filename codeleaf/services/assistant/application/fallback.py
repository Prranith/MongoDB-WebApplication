"""Try providers in order within one shared time budget (Chain of Responsibility).

The whole request must finish inside the serverless limit, so providers share
``total_budget`` seconds: a provider is skipped when under 5 s remain, and a
provider that is not last may use at most ``remaining - 12`` seconds (capped at
``per_call_timeout``) so the next one still has time.

Waiting for a free slot spends the same budget: at most half of what remains,
and the call then gets what is left after the wait.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.services.assistant.application.ports import AIProvider, OnText
from codeleaf.services.assistant.application.throttle import Throttle
from codeleaf.services.assistant.domain.errors import (
    AllProvidersUnavailable,
    NoProviderConfigured,
    ProviderError,
    ProviderHttpError,
    ProviderRejected,
)
from codeleaf.services.assistant.domain.prompt import Prompt

log = get_logger(__name__)

MIN_REMAINING = 5.0
RESERVE_FOR_NEXT = 12.0
MIN_CALL_TIMEOUT = 5.0


@dataclass(frozen=True)
class Completion:
    provider: str
    text: str
    truncated: bool = False


class FallbackChain:
    def __init__(self, providers: Sequence[AIProvider], *, throttle: Throttle, clock: Clock,
                 total_budget: float, per_call_timeout: float) -> None:
        self._providers = tuple(providers)
        self._throttle = throttle
        self._clock = clock
        self._budget = total_budget
        self._per_call = per_call_timeout

    def complete(self, prompt: Prompt, *, on_text: OnText | None = None,
                 on_wait: Callable[[], None] | None = None,
                 on_call: Callable[[bool], None] | None = None) -> Completion:
        """``on_wait`` is called when the request has to wait for a slot, ``on_call`` when it goes to a provider;
        its argument says that this provider starts over after another one already handed text on."""
        if not self._providers:
            raise NoProviderConfigured()
        deadline = self._clock.monotonic() + self._budget
        attempts: list[str] = []
        streamed = False

        def pass_on(text: str) -> None:
            nonlocal streamed
            streamed = True
            on_text(text)

        last_error: ProviderError | None = None
        for position, provider in enumerate(self._providers):
            remaining = deadline - self._clock.monotonic()
            if remaining < MIN_REMAINING:
                attempts.append(f"{provider.name}: skipped, out of time")
                last_error = None
                continue
            try:
                with self._throttle.slot(provider.name, timeout=remaining / 2, on_wait=on_wait):
                    timeout = self._timeout_for(deadline - self._clock.monotonic(),
                                                is_last=position == len(self._providers) - 1)
                    if on_call is not None:
                        on_call(streamed)
                    reply = provider.complete(prompt, timeout=timeout, on_text=pass_on if on_text else None)
                return Completion(provider.name, reply.text, reply.truncated)
            except ProviderError as error:
                attempts.append(error.describe())
                last_error = error
                log.warning("ai_provider_failed", provider=provider.name, reason=error.reason)
        if isinstance(last_error, ProviderHttpError):
            raise ProviderRejected(attempts, status=last_error.status, retry_after=last_error.retry_after)
        raise AllProvidersUnavailable(attempts)

    def _timeout_for(self, remaining: float, *, is_last: bool) -> float:
        timeout = remaining if is_last else min(remaining - RESERVE_FOR_NEXT, self._per_call)
        return max(MIN_CALL_TIMEOUT, timeout)
