"""The built-in AI providers and the HTTP client they share."""

from __future__ import annotations

from collections.abc import Callable

import httpx

from codeleaf.services.assistant.application.providers import ProviderCatalog
from codeleaf.services.assistant.config import AssistantConfig
from codeleaf.services.assistant.infrastructure.gemini import GeminiProvider
from codeleaf.services.assistant.infrastructure.groq import GroqProvider


class OverridableTransport(httpx.BaseTransport):
    """Proxy transport: an optional override (resolved per request) or real HTTP.

    Lets the platform (or a test) supply an ``httpx.BaseTransport`` — an
    egress proxy, a mock — without the assistant knowing which.
    """

    def __init__(self, override: Callable[[], httpx.BaseTransport | None]) -> None:
        self._override = override
        self._default: httpx.BaseTransport | None = None

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        return self._transport().handle_request(request)

    def _transport(self) -> httpx.BaseTransport:
        override = self._override()
        if override is not None:
            return override
        if self._default is None:
            self._default = httpx.HTTPTransport(retries=0)
        return self._default


def default_catalog(config: AssistantConfig, client: httpx.Client) -> ProviderCatalog:
    common = {"temperature": config.temperature, "max_tokens": config.max_tokens, "user_agent": config.user_agent}
    catalog = ProviderCatalog()
    catalog.register("groq", lambda: GroqProvider(config.groq, client, **common) if config.groq.api_key else None)
    catalog.register("gemini",
                     lambda: GeminiProvider(config.gemini, client, **common) if config.gemini.api_key else None)
    return catalog
