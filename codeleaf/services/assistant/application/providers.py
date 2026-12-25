"""Registry of AI provider factories (open for new providers, closed for edits).

A factory returns ``None`` when its provider is not configured (no key), so
the chain is simply built from the names the operator selected.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence

from codeleaf.common.logging import get_logger
from codeleaf.services.assistant.application.ports import AIProvider

log = get_logger(__name__)

ProviderFactory = Callable[[], AIProvider | None]

AUTO = "auto"


def selected_names(provider: str, fallbacks: Sequence[str]) -> tuple[str, ...]:
    """``AI_PROVIDER=auto`` uses ``AI_PROVIDER_FALLBACKS`` in order; anything else names one provider."""
    chosen = provider.strip().lower() or AUTO
    names = fallbacks if chosen == AUTO else (chosen,)
    return tuple(dict.fromkeys(name.strip().lower() for name in names if name.strip()))


class ProviderCatalog:
    def __init__(self) -> None:
        self._factories: dict[str, ProviderFactory] = {}

    def register(self, name: str, factory: ProviderFactory) -> None:
        self._factories[name] = factory

    def build(self, names: Sequence[str]) -> list[AIProvider]:
        providers: list[AIProvider] = []
        for name in names:
            factory = self._factories.get(name)
            if factory is None:
                log.warning("ai_provider_unknown", provider=name)
                continue
            provider = factory()
            if provider is not None:
                providers.append(provider)
        return providers
