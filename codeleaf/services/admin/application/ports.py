"""What the admin use cases need from the outside world.

Every adapter lives in ``infrastructure``; platform objects that already fit
(``RequestLog``, ``RateLimiter``) satisfy these protocols structurally.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any, Protocol

from codeleaf.services.admin.domain.model import AdminAccount, AdminSession, AuditEntry
from codeleaf.services.admin.domain.stream import EventQuestion


class AccountDirectory(Protocol):
    """Where administrator accounts are configured."""

    def is_configured(self) -> bool: ...

    def find(self, email: str) -> AdminAccount | None: ...

    def reference_hash(self) -> str:
        """A configured hash to verify against when the e-mail is unknown (equal timing)."""


class PasswordVerifier(Protocol):
    def verify(self, encoded_hash: str, password: str) -> bool:
        """True when ``password`` matches ``encoded_hash``; False for any malformed hash."""


class SessionStore(Protocol):
    def create(self, session: AdminSession) -> None: ...

    def find_active(self, token_hash: str, now: datetime) -> AdminSession | None: ...

    def touch(self, token_hash: str, at: datetime) -> None: ...

    def delete(self, token_hash: str) -> None: ...


class AuditLog(Protocol):
    def append(self, entry: AuditEntry) -> None: ...

    def recent(self, limit: int) -> list[AuditEntry]: ...

    def search(self, question: EventQuestion, *, limit: int) -> list[AuditEntry]:
        """Newest first; ``question.source`` is not looked at."""

    def forget_account(self, user_id: str, email: str) -> None:
        """Erase the name and e-mail of a deleted account; what was done to it, when and by whom stays."""


class PlatformEventLog(Protocol):
    """What happened on the platform, kept from announced domain events."""

    def append(self, *, action: str, target: str, actor_id: str, at: datetime, details: Mapping[str, Any]) -> None: ...

    def search(self, question: EventQuestion, *, limit: int) -> list[dict[str, Any]]:
        """Newest first: ``{"id", "at", "action", "target", "actorId", "details"}``."""


class ClusterProbe(Protocol):
    def clusters(self) -> list[dict[str, Any]]:
        """Per database cluster: ``{"name", "status", "pingMs", "databases", "usedBytes", ...}``."""


class RequestHistory(Protocol):
    """Platform request telemetry (``codeleaf.common.telemetry.RequestLog``)."""

    def summary(self, window_seconds: int, *, bucket_seconds: int | None = None) -> dict[str, Any]:
        """Totals, latency, routes and a ``timeline`` of ``{t, requests, failures, ...}`` buckets."""

    def failures(self, hours: int = 24, *, limit: int = 50) -> dict[str, Any]:
        """``{"hours", "total", "byCaller": [...], "byRoute": [...]}`` for status >= 400."""

    def recent(self, *, limit: int = 100, before: datetime | None = None, before_id: str | None = None,
               subject: str | None = None, path: str | None = None,
               min_status: int | None = None) -> list[dict[str, Any]]:
        """Newest first by ``(at, id)``; ``before`` + ``before_id`` continue after that row.
        From ``min_status`` 500 on, only answers where the server failed: no refusals by a switch."""

    def subject_activity(self, subject: str, *, limit: int = 50) -> list[dict[str, Any]]: ...

    def subject_stats(self, subjects: Iterable[str], *, since: datetime) -> dict[str, dict[str, Any]]:
        """subject -> ``{"requests", "failures", "last"}`` since ``since``."""


class ProcessStats(Protocol):
    """Process numbers of this and every warm instance (``codeleaf.common.instances.InstanceMonitor``)."""

    def snapshot(self) -> dict[str, Any]: ...

    def instances(self) -> list[dict[str, Any]]: ...


class RateLimitControl(Protocol):
    """Live rate-limit rules (``codeleaf.common.ratelimit.RateLimiter``)."""

    def snapshot(self) -> dict[str, Any]: ...

    def update(self, *, enabled: bool | None = None, rules: dict[str, dict] | None = None,
               adaptive: Mapping[str, Any] | None = None, actor: str = "") -> None: ...


class DatabaseProbe(Protocol):
    def check(self) -> dict[str, Any]:
        """``{"status": "healthy"|"down"|"memory", "pingMs": float|None}``, plus when reachable
        ``server``, ``serverStatus`` (if permitted), ``databases`` (with ``collectionStats``) and ``pool``."""


class DeploymentInfo(Protocol):
    def describe(self) -> dict[str, Any]:
        """Non-secret facts about the running deployment (and recent deployments when available)."""


class RuntimeProbe(Protocol):
    def runtimes(self) -> dict[str, Any]:
        """``{"wasmRuntimes": [...], "jdk", "javaOnPath", "quickjs"}``."""

    def cache(self) -> dict[str, Any]:
        """``{"backend", "scope", "caches", "entries"}`` for this process."""
