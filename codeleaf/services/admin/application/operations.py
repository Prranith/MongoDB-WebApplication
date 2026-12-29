"""Console use cases for platform-wide operations: overview, instances, rate limits."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import timedelta
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.errors import ValidationFailed
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.best_effort import best_effort
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.ports import ProcessStats, RateLimitControl, RequestHistory
from codeleaf.services.admin.domain.model import AdminActor
from codeleaf.services.admin.domain.rate_limits import summarize_blocked


class OverviewService:
    """The live dashboard: counts from every enabled service plus platform health."""

    def __init__(self, collaborators: Collaborators, requests: RequestHistory, limiter: RateLimitControl,
                 clock: Clock, process: ProcessStats | None = None) -> None:
        self._c = collaborators
        self._requests = requests
        self._limiter = limiter
        self._clock = clock
        self._process = process

    def overview(self, window_seconds: int, enabled_services: Sequence[str]) -> dict[str, Any]:
        c = self._c
        return {
            "counts": {
                "users": c.identity.query(lambda s: s.stats(), None),
                "exams": c.exams.query(lambda s: s.stats(), None),
                "meetings": c.meetings.query(lambda s: s.stats(), None),
            },
            "jobs": c.jobs.query(lambda s: s.stats(window_seconds), None),
            "requests": best_effort(lambda: self._requests.summary(window_seconds), None, section="requests"),
            "rateLimits": best_effort(self._limiter.snapshot, None, section="rate_limits"),
            "services": {"enabled": list(enabled_services), "capabilities": c.capabilities()},
            "process": best_effort(self._process.snapshot, None, section="process") if self._process else None,
            "instances": best_effort(self._process.instances, None, section="instances") if self._process else None,
            "asOf": self._clock.now(),
        }


class InstanceReport:
    """This process and every warm instance: CPU, memory, uptime, requests served."""

    def __init__(self, process: ProcessStats | None, clock: Clock) -> None:
        self._process = process
        self._clock = clock

    def report(self) -> dict[str, Any]:
        if self._process is None:
            return {"current": None, "instances": [], "asOf": self._clock.now()}
        return {"current": self._process.snapshot(), "instances": self._process.instances(),
                "asOf": self._clock.now()}


class RateLimitAdministration:
    BLOCKED_WINDOW = timedelta(hours=1)
    BLOCKED_SCAN = 1000

    def __init__(self, limiter: RateLimitControl, requests: RequestHistory, auditor: Auditor, clock: Clock) -> None:
        self._limiter = limiter
        self._requests = requests
        self._auditor = auditor
        self._clock = clock

    def view(self) -> dict[str, Any]:
        return {**self._limiter.snapshot(), "blockedLastHour": self._blocked_last_hour()}

    def update(self, actor: AdminActor, *, enabled: bool | None,
               rules: Mapping[str, Mapping[str, Any] | None] | None,
               adaptive: Mapping[str, Any] | None = None) -> dict[str, Any]:
        """``adaptive`` holds only the load settings to change; ``None`` as a value resets that one."""
        if enabled is None and not rules and not adaptive:
            raise ValidationFailed("Provide enabled, adaptive or at least one rule to change")
        snapshot = self._limiter.snapshot()
        if enabled is None and snapshot.get("envEnabled", True):
            # The limiter stores {"enabled": None} as "remove the override",
            # which would silently re-enable limits; keep the current switch.
            enabled = bool(snapshot.get("enabled", True))
        changes = {name: (dict(rule) if rule is not None else None) for name, rule in (rules or {}).items()}

        def apply() -> dict[str, Any]:
            self._limiter.update(enabled=enabled, rules=changes, adaptive=adaptive, actor=actor.email)
            return self.view()

        metadata: dict[str, Any] = {"enabled": enabled, "rules": changes}
        if adaptive:
            metadata["adaptive"] = dict(adaptive)
        return self._auditor.perform(actor, "rate_limits.update", "rate_limits", apply, metadata=metadata)

    def _blocked_last_hour(self) -> list[dict[str, Any]]:
        since = self._clock.now() - self.BLOCKED_WINDOW
        rows = best_effort(lambda: self._requests.recent(limit=self.BLOCKED_SCAN, min_status=429), [],
                           section="blocked_requests")
        return summarize_blocked(rows, since)
