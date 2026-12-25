"""Identity: who users are. Provided by ``services.identity``.

Session resolution for HTTP requests is the platform-level
:class:`codeleaf.common.security.PrincipalResolver`, which identity also
provides.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol


@dataclass(frozen=True)
class UserSummary:
    id: str
    name: str
    email: str
    college: str = ""
    status: str = "active"  # "active" | "suspended"
    created_at: datetime | None = None


class UserDirectory(Protocol):
    def get(self, user_id: str) -> UserSummary | None: ...

    def get_many(self, user_ids: list[str]) -> dict[str, UserSummary]: ...


@dataclass(frozen=True)
class UserListPage:
    items: list[UserSummary]
    next_cursor: str | None
    total: int | None = None


@dataclass(frozen=True)
class UserDetail:
    user: UserSummary
    profile: dict[str, Any] = field(default_factory=dict)
    sessions: list[dict[str, Any]] = field(default_factory=list)
    auth_events: list[dict[str, Any]] = field(default_factory=list)


@dataclass(frozen=True)
class AccountActivity:
    """What the admin user list shows next to each account (no secrets)."""

    user_id: str
    name: str = ""
    email: str = ""
    avatar: str = ""                       # a small data URL or "" (large photos are left out)
    has_avatar: bool = False
    providers: tuple[str, ...] = ()        # e.g. ("password", "google")
    email_verified: bool = False
    active_sessions: int = 0
    last_seen_at: datetime | None = None   # latest session activity


class IdentityAdmin(Protocol):
    """Operations the admin console performs on accounts."""

    def list_users(self, *, query: str = "", status: str = "", cursor: str | None = None,
                   limit: int = 50) -> UserListPage: ...

    def user_detail(self, user_id: str) -> UserDetail | None: ...

    def revoke_sessions(self, user_id: str) -> int: ...

    def set_status(self, user_id: str, status: str) -> UserSummary:
        """Change an account's status.

        Suspending signs the account out everywhere; callers must not revoke sessions again.
        """
        ...

    def delete_user(self, user_id: str) -> None: ...

    def recent_auth_events(self, limit: int = 300) -> list[dict[str, Any]]: ...

    def stats(self) -> dict[str, int]: ...

    def account_activity(self, user_ids: list[str]) -> dict[str, AccountActivity]:
        """Activity for the known accounts among ``user_ids`` (unknown ids are omitted)."""
