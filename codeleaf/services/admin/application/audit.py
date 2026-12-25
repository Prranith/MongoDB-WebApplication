"""The admin audit trail: every console write is recorded, with its outcome."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any, TypeVar

from codeleaf.common.clock import Clock
from codeleaf.common.errors import AppError
from codeleaf.common.logging import get_logger
from codeleaf.services.admin.application.ports import AuditLog
from codeleaf.services.admin.domain.model import AdminActor, AuditEntry, Outcome

log = get_logger(__name__)

T = TypeVar("T")

_MAX_TARGET = 200


class Auditor:
    def __init__(self, store: AuditLog, clock: Clock) -> None:
        self._store = store
        self._clock = clock

    def perform(self, actor: AdminActor, action: str, target: str, operation: Callable[[], T], *,
                metadata: Mapping[str, Any] | None = None,
                describe: Callable[[T], Mapping[str, Any]] | None = None) -> T:
        """Run a write and audit it as succeeded or failed (Template Method).

        ``describe`` adds facts from the result (e.g. how many sessions were
        revoked) to the entry's metadata.
        """
        try:
            result = operation()
        except AppError as exc:
            self.record(actor, action, target, outcome=Outcome.FAILED,
                        metadata={**(metadata or {}), "error": exc.code})
            raise
        extra = dict(describe(result)) if describe else {}
        self.record(actor, action, target, metadata={**(metadata or {}), **extra})
        return result

    def record(self, actor: AdminActor, action: str, target: str = "", *, outcome: Outcome = Outcome.SUCCESS,
               metadata: Mapping[str, Any] | None = None) -> None:
        self._append(actor.email, actor.role.value, action, target, outcome, metadata, actor.correlation_id)

    def record_attempt(self, email: str, action: str, *, outcome: Outcome, correlation_id: str = "") -> None:
        """An entry for someone who is not (yet) an authenticated administrator."""
        self._append(email, "unknown", action, email, outcome, None, correlation_id)

    def recent(self, limit: int) -> list[AuditEntry]:
        return self._store.recent(limit)

    def _append(self, email: str, role: str, action: str, target: str, outcome: Outcome,
                metadata: Mapping[str, Any] | None, correlation_id: str) -> None:
        entry = AuditEntry(admin_email=email[:_MAX_TARGET], role=role, action=action,
                           target=str(target or "")[:_MAX_TARGET], outcome=outcome,
                           created_at=self._clock.now(), metadata=dict(metadata or {}),
                           correlation_id=correlation_id)
        try:
            self._store.append(entry)
        except Exception:  # noqa: BLE001 - a failed audit write is logged, never hidden
            log.error("admin_audit_write_failed", action=action, target=entry.target, exc_info=True)
