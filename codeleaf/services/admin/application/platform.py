"""Console use cases for the platform's live switches (backed by ``PlatformControls``)."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Any

from codeleaf.services.admin.application.audit import Auditor, changes
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.domain.model import AdminActor

_FACTS = ("enabled", "message", "includeRunning", "text", "level", "startsAt", "endsAt")


class PlatformAdministration:
    """Every change answers with the whole panel, so the console never shows a stale switch."""

    def __init__(self, collaborators: Collaborators, auditor: Auditor) -> None:
        self._c = collaborators
        self._auditor = auditor

    def view(self) -> dict[str, Any]:
        return self._c.platform.require().overview()

    def set_feature(self, actor: AdminActor, key: str, *, enabled: bool, message: str) -> dict[str, Any]:
        controls = self._c.platform.require()
        return self._change(actor, "platform.feature", key, lambda: controls.set_feature(
            key, enabled=enabled, message=message, actor=actor.email))

    def set_maintenance(self, actor: AdminActor, *, enabled: bool, message: str,
                        include_running: bool) -> dict[str, Any]:
        controls = self._c.platform.require()
        return self._change(actor, "platform.maintenance", "maintenance", lambda: controls.set_maintenance(
            enabled=enabled, message=message, include_running=include_running, actor=actor.email))

    def set_announcement(self, actor: AdminActor, *, text: str, level: str, starts_at: datetime | None,
                         ends_at: datetime | None) -> dict[str, Any]:
        controls = self._c.platform.require()
        return self._change(actor, "platform.announcement", "announcement", lambda: controls.set_announcement(
            text=text, level=level, starts_at=starts_at, ends_at=ends_at, actor=actor.email))

    def clear_announcement(self, actor: AdminActor) -> dict[str, Any]:
        controls = self._c.platform.require()
        return self._change(actor, "platform.announcement_clear", "announcement",
                            lambda: (controls.clear_announcement(actor=actor.email), None))

    def _change(self, actor: AdminActor, action: str, target: str,
                operation: Callable[[], tuple[dict | None, dict | None]]) -> dict[str, Any]:
        self._auditor.perform(actor, action, target, operation,
                              describe=lambda pair: changes(pair[0], pair[1], _FACTS))
        return self.view()
