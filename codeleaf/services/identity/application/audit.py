"""The authentication audit trail."""

from __future__ import annotations

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.services.identity.application.ports import AuthEventLog
from codeleaf.services.identity.domain.model import AuthEvent, AuthEventKind, ClientInfo

log = get_logger(__name__)


class AuthAudit:
    def __init__(self, events: AuthEventLog, clock: Clock) -> None:
        self._events = events
        self._clock = clock

    def record(self, kind: AuthEventKind, client: ClientInfo, *, user_id: str | None = None,
               success: bool = True, reason: str = "") -> None:
        event = AuthEvent(kind=kind, created_at=self._clock.now(), user_id=user_id, success=success,
                          reason=reason[:300], ip=client.ip, user_agent=client.user_agent)
        try:
            self._events.record(event)
        except Exception:  # noqa: BLE001 - auditing must never block signing in
            log.warning("auth_audit_failed", kind=kind.value, exc_info=True)
