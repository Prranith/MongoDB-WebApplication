"""What the platform controls need from outside."""

from __future__ import annotations

from typing import Any, Protocol


class SettingsStore(Protocol):
    """One settings document shared by every instance (``common.live_settings.LiveSettings``)."""

    def overrides(self) -> dict[str, Any]:
        """The stored values; the last known ones when they cannot be read."""

    def update(self, changes: dict[str, Any], *, actor: str = "") -> dict[str, Any]:
        """Set fields (dotted paths allowed); ``None`` removes a field."""


class Seats(Protocol):
    """Who is already inside a room, so a paused join never locks a person out of running work."""

    def in_exam(self, room_id: str, account_id: str) -> bool: ...

    def in_meeting(self, room_id: str, account_id: str) -> bool: ...
