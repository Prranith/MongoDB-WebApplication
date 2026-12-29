"""Identity domain: accounts, sessions and the short-lived records around them.

Pure Python; persistence adapters translate these to and from documents.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from enum import Enum


class UserStatus(str, Enum):
    ACTIVE = "active"
    SUSPENDED = "suspended"

    @classmethod
    def parse(cls, raw: object) -> UserStatus:
        try:
            return cls(str(raw or cls.ACTIVE.value))
        except ValueError:
            return cls.SUSPENDED  # unknown states never grant access


class ProfileVisibility(str, Enum):
    MEMBERS = "members"
    PUBLIC = "public"


@dataclass(frozen=True)
class Link:
    label: str
    url: str


@dataclass(frozen=True)
class Preferences:
    email_notifications: bool = True
    assessment_reminders: bool = True
    profile_visibility: ProfileVisibility = ProfileVisibility.MEMBERS


@dataclass(frozen=True)
class User:
    id: str
    email: str
    name: str
    password_hash: str = field(default="", repr=False)
    status: UserStatus = UserStatus.ACTIVE
    email_verified: bool = False
    college: str = ""
    avatar: str = field(default="", repr=False)
    cover: str = field(default="", repr=False)
    phone: str = ""
    bio: str = ""
    links: tuple[Link, ...] = ()
    preferences: Preferences = field(default_factory=Preferences)
    providers: tuple[str, ...] = ("password",)
    created_at: datetime | None = None
    updated_at: datetime | None = None

    @property
    def display_name(self) -> str:
        return self.name or self.email.split("@")[0]

    @property
    def is_active(self) -> bool:
        return self.status is UserStatus.ACTIVE

    @property
    def can_sign_in(self) -> bool:
        return self.is_active and self.email_verified


@dataclass(frozen=True)
class NewUser:
    email: str
    name: str
    college: str
    password_hash: str = field(repr=False)


@dataclass(frozen=True)
class Session:
    id: str            # sha256 of the opaque token; the token itself is never stored
    user_id: str
    created_at: datetime
    last_seen_at: datetime
    expires_at: datetime
    ip: str = ""
    user_agent: str = ""


@dataclass(frozen=True)
class PendingSignup:
    email: str
    name: str
    college: str
    password_hash: str = field(repr=False)
    otp_hash: str = field(repr=False)
    attempts: int = 0
    created_at: datetime | None = None
    expires_at: datetime | None = None

    def with_new_code(self, otp_hash: str, now: datetime, ttl: timedelta) -> PendingSignup:
        """The same request with a fresh code: attempts reset, expiry restarted, first creation time kept."""
        return replace(self, otp_hash=otp_hash, attempts=0, created_at=self.created_at or now, expires_at=now + ttl)


@dataclass(frozen=True)
class PasswordReset:
    email: str
    token_hash: str = field(repr=False)
    created_at: datetime | None = None
    expires_at: datetime | None = None
    used: bool = False


class AuthEventKind(str, Enum):
    SIGNUP = "signup"
    LOGIN = "login"
    LOGOUT = "logout"
    PASSWORD_RESET = "password_reset"
    PASSWORD_CHANGE = "password_change"
    ACCOUNT_DELETED = "account_deleted"


@dataclass(frozen=True)
class ClientInfo:
    """Where a request came from, for sessions and the audit trail."""

    ip: str = ""
    user_agent: str = ""

    def __post_init__(self) -> None:
        object.__setattr__(self, "ip", (self.ip or "")[:120])
        object.__setattr__(self, "user_agent", (self.user_agent or "")[:300])


@dataclass(frozen=True)
class AuthEvent:
    kind: AuthEventKind
    created_at: datetime
    user_id: str | None = None
    success: bool = True
    reason: str = ""
    ip: str = ""
    user_agent: str = ""
    id: str = ""   # set by the store
