"""Admin domain: accounts, sessions, the acting administrator, audit entries."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import Enum
from typing import Any

from codeleaf.services.admin.domain.roles import Permission, Role


@dataclass(frozen=True)
class AdminAccount:
    """A configured administrator. ``password_hash`` never leaves the service."""

    email: str
    password_hash: str = field(repr=False)
    role: Role


@dataclass(frozen=True)
class AdminSession:
    """The server-side record of a signed-in administrator.

    The browser only holds an opaque token; the record is keyed by its
    SHA-256, and the role is read from here, never from the client.
    """

    token_hash: str
    email: str
    role: Role
    csrf_hash: str = field(repr=False)
    created_at: datetime
    last_seen_at: datetime
    expires_at: datetime

    def is_active(self, now: datetime) -> bool:
        return self.expires_at > now

    def needs_touch(self, now: datetime, interval: timedelta) -> bool:
        return now - self.last_seen_at >= interval


@dataclass(frozen=True)
class AdminActor:
    """Who is performing a console request, for authorization and audit."""

    email: str
    role: Role
    correlation_id: str = ""

    def can(self, permission: Permission) -> bool:
        return self.role.allows(permission)


class Outcome(str, Enum):
    SUCCESS = "success"
    FAILED = "failed"
    DENIED = "denied"


@dataclass(frozen=True)
class AuditEntry:
    admin_email: str
    role: str
    action: str
    target: str
    outcome: Outcome
    created_at: datetime
    metadata: dict[str, Any] = field(default_factory=dict)
    correlation_id: str = ""
    id: str = ""   # given by the store


@dataclass(frozen=True)
class SessionPolicy:
    """How long admin sessions live and how often their activity is recorded."""

    ttl: timedelta
    touch_interval: timedelta = timedelta(seconds=60)

    MIN_TTL = timedelta(seconds=900)

    def __post_init__(self) -> None:
        if self.ttl < self.MIN_TTL:
            raise ValueError("Admin sessions must last at least 15 minutes")


@dataclass(frozen=True)
class Integration:
    """Whether an external integration is configured. Never carries the secret."""

    name: str
    configured: bool
    use: str
