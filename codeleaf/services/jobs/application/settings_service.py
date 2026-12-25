"""Live queue settings: environment defaults overlaid with operator overrides."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from codeleaf.common.clock import iso
from codeleaf.services.jobs.application.ports import SettingsStore
from codeleaf.services.jobs.domain.settings import FIELDS, INT_LIMITS, QueueSettings, validate_changes


class QueueSettingsService:
    def __init__(self, store: SettingsStore, defaults: QueueSettings, *, start_window_seconds: float) -> None:
        self._store = store
        self._defaults = defaults
        self._start_window = start_window_seconds

    @property
    def start_window_seconds(self) -> float:
        return self._start_window

    def current(self) -> QueueSettings:
        """Effective values; a cached read refreshed every few seconds."""
        return self._defaults.overlaid(self._store.overrides())

    def describe(self) -> dict[str, Any]:
        overrides = self._store.overrides()
        return self._describe(overrides)

    def update(self, changes: Mapping[str, Any], *, actor: str) -> dict[str, Any]:
        accepted = validate_changes(changes)
        overrides = self._store.update(accepted, actor=actor) if accepted else self._store.overrides()
        return self._describe(overrides)

    def _describe(self, overrides: Mapping[str, Any]) -> dict[str, Any]:
        effective = self._defaults.overlaid(overrides)
        updated_at = overrides.get("updatedAt")
        return {
            **effective.to_wire(),
            "defaults": self._defaults.to_wire(),
            "source": {name: ("admin" if name in overrides else "default") for name in FIELDS},
            "limits": {name: {"min": limit.low, "max": limit.high} for name, limit in INT_LIMITS.items()},
            "startWindowSeconds": self._start_window,
            "updatedAt": iso(updated_at) if updated_at is not None else None,
            "updatedBy": overrides.get("updatedBy") or None,
        }
