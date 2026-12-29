"""Live switches over the whole platform. Provided by ``services.platform_controls``.

An administrator can pause a feature (with a message for the people who meet
it), put the platform in maintenance and show an announcement. Changes are
stored once and reach every instance within seconds, without a redeploy.

Enforcement happens in one place, before any route runs (see
:class:`codeleaf.common.http.request_gate.RequestGate`), so services do not
check switches themselves and the classic API obeys them too.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Protocol


#: Every blocked call answers 503 with this code; ``details.feature`` names the switch.
FEATURE_DISABLED = "FEATURE_DISABLED"

#: ``level`` values of an announcement.
ANNOUNCEMENT_LEVELS = ("info", "warning", "critical")


class PlatformControls(Protocol):
    """What the admin console reads and changes. Every change returns ``(before, after)`` for the audit trail."""

    def overview(self) -> dict[str, Any]:
        """The catalogue with each switch's state, maintenance and the announcement, for the console."""

    def set_feature(self, key: str, *, enabled: bool, message: str, actor: str) -> tuple[dict, dict]:
        """Raises ``NotFound`` for a key that is not in the catalogue."""

    def set_maintenance(self, *, enabled: bool, message: str, include_running: bool,
                        actor: str) -> tuple[dict, dict]: ...

    def set_announcement(self, *, text: str, level: str, starts_at: datetime | None, ends_at: datetime | None,
                         actor: str) -> tuple[dict | None, dict]: ...

    def clear_announcement(self, *, actor: str) -> dict | None:
        """Remove the announcement; returns the one that was set."""
