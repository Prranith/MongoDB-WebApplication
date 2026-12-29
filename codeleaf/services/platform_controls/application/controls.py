"""Reading and changing the switches."""

from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.common.logging import get_logger
from codeleaf.contracts.platform import ANNOUNCEMENT_LEVELS
from codeleaf.services.platform_controls.application.ports import SettingsStore
from codeleaf.services.platform_controls.domain import catalogue
from codeleaf.services.platform_controls.domain.model import (
    MAX_ANNOUNCEMENT,
    MAX_MESSAGE,
    Announcement,
    Maintenance,
    PlatformState,
    parse_state,
)

log = get_logger(__name__)


@dataclass(frozen=True)
class _Snapshot:
    state: PlatformState
    read_at: float


class ControlPanel:
    """Implements ``contracts.platform.PlatformControls`` over live settings.

    :meth:`state` answers from memory; :meth:`is_stale` tells a caller on the
    event loop when the next :meth:`state` call may read the database. One
    caller at a time reads it; the others go on with the last known state.
    """

    #: How long a request on a new instance waits for the first read before it assumes everything is on.
    FIRST_READ_SECONDS = 3.0

    def __init__(self, settings: SettingsStore, clock: Clock, *, refresh_seconds: float = 10.0) -> None:
        self._settings = settings
        self._clock = clock
        self._refresh = refresh_seconds
        self._snapshot: _Snapshot | None = None
        self._access = threading.Lock()   # held while the settings are read or changed

    # Reads --------------------------------------------------------------------
    def is_stale(self) -> bool:
        snapshot = self._snapshot
        return snapshot is None or self._clock.monotonic() - snapshot.read_at >= self._refresh

    def state(self) -> PlatformState:
        """The current switches. Never raises: with nothing readable, everything is on."""
        snapshot = self._snapshot
        if snapshot is not None and not self.is_stale():
            return snapshot.state
        if not self._access.acquire(timeout=0 if snapshot else self.FIRST_READ_SECONDS):
            return snapshot.state if snapshot else PlatformState()
        try:
            if self.is_stale():   # else another caller read it while this one waited
                self._read()
            return self._snapshot.state
        finally:
            self._access.release()

    def _read(self) -> None:
        """Replace the snapshot. The caller holds the lock."""
        try:
            state = parse_state(self._settings.overrides())
        except Exception as exc:  # noqa: BLE001 - a settings failure must not close the platform
            log.warning("platform_controls_unreadable", error=type(exc).__name__)
            state = self._snapshot.state if self._snapshot else PlatformState()
        self._snapshot = _Snapshot(state, self._clock.monotonic())

    def status(self) -> dict[str, Any]:
        """The public view: what is off, maintenance, and the announcement if it is showing now."""
        state, now = self.state(), self._clock.now()
        announcement = state.announcement
        maintenance = state.maintenance
        return {
            "status": "maintenance" if maintenance.enabled else "ok",
            "maintenance": {"enabled": maintenance.enabled, "include_running": maintenance.include_running,
                            "message": maintenance.shown_message if maintenance.enabled else ""},
            "announcement": {"id": announcement.id, "text": announcement.text, "level": announcement.level,
                             "starts_at": announcement.starts_at, "ends_at": announcement.ends_at}
            if announcement is not None and announcement.active(now) else None,
            "disabled_features": [{"feature": block.feature, "label": catalogue.BY_KEY[block.feature].label,
                                   "group": catalogue.BY_KEY[block.feature].group, "message": block.message}
                                  for block in state.blocks()],
            "as_of": now,
        }

    def overview(self) -> dict[str, Any]:
        state = self.state()
        return {"groups": [{"key": key, "label": label} for key, label in catalogue.GROUPS],
                "features": [self._feature_row(state, feature) for feature in catalogue.FEATURES],
                "maintenance": _maintenance_row(state.maintenance),
                "announcement": self._announcement_row(state.announcement),
                "limits": {"message": MAX_MESSAGE, "announcement": MAX_ANNOUNCEMENT, "levels": ANNOUNCEMENT_LEVELS,
                           "refreshSeconds": self._refresh}}

    # Changes --------------------------------------------------------------------
    def set_feature(self, key: str, *, enabled: bool, message: str, actor: str) -> tuple[dict, dict]:
        feature = catalogue.BY_KEY.get(key)
        if feature is None:
            raise NotFound("Unknown feature", code="FEATURE_NOT_FOUND")
        before = _switch_row(self.state(), key)
        self._save({f"features.{key}": {"enabled": enabled, "message": _checked(message, MAX_MESSAGE, "message"),
                                        "updatedBy": actor, "updatedAt": self._clock.now()}}, actor)
        return before, _switch_row(self.state(), key)

    def set_maintenance(self, *, enabled: bool, message: str, include_running: bool,
                        actor: str) -> tuple[dict, dict]:
        before = _maintenance_values(self.state().maintenance)
        self._save({"maintenance": {"enabled": enabled, "message": _checked(message, MAX_MESSAGE, "message"),
                                    "includeRunning": include_running, "updatedBy": actor,
                                    "updatedAt": self._clock.now()}}, actor)
        return before, _maintenance_values(self.state().maintenance)

    def set_announcement(self, *, text: str, level: str, starts_at: datetime | None, ends_at: datetime | None,
                         actor: str) -> tuple[dict | None, dict]:
        text = _checked(text, MAX_ANNOUNCEMENT, "text")
        if not text:
            raise ValidationFailed("text is required", details={"field": "text"})
        if level not in ANNOUNCEMENT_LEVELS:
            raise ValidationFailed(f"level must be one of {', '.join(ANNOUNCEMENT_LEVELS)}",
                                   details={"field": "level"})
        if ends_at is not None and ends_at <= (starts_at or self._clock.now()):
            raise ValidationFailed("endsAt must be in the future and after startsAt", details={"field": "endsAt"})
        before = _announcement_values(self.state().announcement)
        self._save({"announcement": {"text": text, "level": level, "startsAt": starts_at, "endsAt": ends_at,
                                     "updatedBy": actor, "updatedAt": self._clock.now()}}, actor)
        return before, _announcement_values(self.state().announcement) or {}

    def clear_announcement(self, *, actor: str) -> dict | None:
        before = _announcement_values(self.state().announcement)
        self._save({"announcement": None}, actor)
        return before

    def _save(self, changes: dict[str, Any], actor: str) -> None:
        with self._access:   # a read that began before the change cannot replace what is read after it
            self._settings.update(changes, actor=actor)
            self._read()

    # Rows ---------------------------------------------------------------------
    @staticmethod
    def _feature_row(state: PlatformState, feature: catalogue.Feature) -> dict[str, Any]:
        switch = state.switch(feature.key)
        return {"key": feature.key, "label": feature.label, "description": feature.description,
                "group": feature.group, "parent": feature.parent, "default": feature.enabled,
                "enabled": switch.enabled, "effective": state.block_for(feature.key) is None,
                "message": switch.message, "defaultMessage": feature.message,
                "updatedBy": switch.updated_by, "updatedAt": switch.updated_at}

    def _announcement_row(self, announcement: Announcement | None) -> dict[str, Any] | None:
        if announcement is None:
            return None
        now = self._clock.now()
        phase = ("active" if announcement.active(now) else
                 "scheduled" if announcement.starts_at and now < announcement.starts_at else "ended")
        return {"id": announcement.id, **(_announcement_values(announcement) or {}), "state": phase,
                "updatedBy": announcement.updated_by, "updatedAt": announcement.updated_at}


def _checked(value: str, limit: int, name: str) -> str:
    text = " ".join((value or "").split())
    if len(text) > limit:
        raise ValidationFailed(f"{name} must be at most {limit} characters", details={"field": name})
    return text


def _switch_row(state: PlatformState, key: str) -> dict[str, Any]:
    switch = state.switch(key)
    return {"enabled": switch.enabled, "message": switch.message}


def _maintenance_values(maintenance: Maintenance) -> dict[str, Any]:
    return {"enabled": maintenance.enabled, "message": maintenance.message,
            "includeRunning": maintenance.include_running}


def _maintenance_row(maintenance: Maintenance) -> dict[str, Any]:
    return {**_maintenance_values(maintenance), "defaultMessage": catalogue.MAINTENANCE_MESSAGE,
            "updatedBy": maintenance.updated_by, "updatedAt": maintenance.updated_at}


def _announcement_values(announcement: Announcement | None) -> dict[str, Any] | None:
    if announcement is None:
        return None
    return {"text": announcement.text, "level": announcement.level, "startsAt": announcement.starts_at,
            "endsAt": announcement.ends_at}
