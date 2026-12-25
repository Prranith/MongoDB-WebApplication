"""Console use cases for system status and the audit trail."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.best_effort import best_effort
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.ports import DatabaseProbe, DeploymentInfo, RuntimeProbe
from codeleaf.services.admin.domain.model import AuditEntry, Integration


class SystemStatus:
    def __init__(self, database: DatabaseProbe, deployment: DeploymentInfo, integrations: Sequence[Integration],
                 collaborators: Collaborators, clock: Clock, runtime: RuntimeProbe | None = None) -> None:
        self._database = database
        self._deployment = deployment
        self._integrations = tuple(integrations)
        self._c = collaborators
        self._clock = clock
        self._runtime = runtime

    def report(self, enabled_services: Sequence[str]) -> dict[str, Any]:
        return {
            "database": self._database.check(),
            "services": {"enabled": list(enabled_services), "capabilities": self._c.capabilities()},
            "integrations": [{"name": i.name, "configured": i.configured, "use": i.use} for i in self._integrations],
            "deployment": self._deployment.describe(),
            "runtimes": best_effort(self._runtime.runtimes, {}, section="runtimes") if self._runtime else {},
            "cache": best_effort(self._runtime.cache, {}, section="cache") if self._runtime else {},
            "checkedAt": self._clock.now(),
        }


@dataclass(frozen=True)
class AuditView:
    admin: list[AuditEntry]
    auth: list[dict[str, Any]] | None  # None when the identity service is not enabled


class AuditTrail:
    def __init__(self, auditor: Auditor, collaborators: Collaborators) -> None:
        self._auditor = auditor
        self._c = collaborators

    def recent(self, limit: int) -> AuditView:
        return AuditView(admin=self._auditor.recent(limit),
                         auth=self._c.identity.query(lambda identity: identity.recent_auth_events(limit), None))
