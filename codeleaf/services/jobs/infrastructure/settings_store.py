"""Queue settings persisted through the platform's ``LiveSettings``."""

from __future__ import annotations

from typing import Any

from codeleaf.common.live_settings import LiveSettings
from codeleaf.services.jobs.infrastructure.errors import store_call


class LiveSettingsStore:
    """Reads never fail (``LiveSettings`` keeps the last known values);
    writes report an unreachable store as ``StoreUnavailable``."""

    def __init__(self, live: LiveSettings) -> None:
        self._live = live

    def overrides(self) -> dict[str, Any]:
        return self._live.overrides()

    @store_call
    def update(self, changes: dict[str, Any], *, actor: str = "") -> dict[str, Any]:
        return self._live.update(changes, actor=actor)
