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
    email_verified: bool | None = None  # None: not stated


class UserDirectory(Protocol):
    def get(self, user_id: str) -> UserSummary | None: ...

    def get_many(self, user_ids: list[str]) -> dict[str, UserSummary]: ...


@dataclass(frozen=True)
class UserListPage:
    items: list[UserSummary]
    next_cursor: str | None
    total: int | None = None
    matched: int | None = None   # accounts matching the query and filters (counted up to a bound)


#: ``sort`` values of :meth:`IdentityAdmin.list_users`.
USER_SORTS = ("newest", "oldest", "name", "email")


@dataclass(frozen=True)
class UserFilter:
    """Extra conditions on the operators' user list; the defaults keep every account."""

    verified: bool | None = None
    college: str = ""                      # the exact college name, case ignored
    created_after: datetime | None = None
    created_before: datetime | None = None
    online: bool = False                   # only accounts with session activity in the last 10 minutes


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
                   limit: int = 50, filters: UserFilter | None = None, sort: str = "newest") -> UserListPage:
        """``total`` counts the accounts with this ``status``; ``matched`` those that fit the whole question."""

    def user_detail(self, user_id: str) -> UserDetail | None: ...

    def revoke_sessions(self, user_id: str) -> int: ...

    def set_status(self, user_id: str, status: str) -> UserSummary:
        """Change an account's status.

        Suspending signs the account out everywhere; callers must not revoke sessions again.
        """
        ...

    def delete_user(self, user_id: str) -> None: ...

    def recent_auth_events(self, limit: int = 300, *, until: datetime | None = None, since: datetime | None = None,
                           user_id: str = "", kind: str = "",
                           success: bool | None = None) -> list[dict[str, Any]]:
        """Newest first, each with an ``id``; ``until`` and ``since`` are inclusive."""

    def stats(self) -> dict[str, int]: ...

    def account_activity(self, user_ids: list[str]) -> dict[str, AccountActivity]:
        """Activity for the known accounts among ``user_ids`` (unknown ids are omitted)."""


@dataclass(frozen=True)
class AccountChange:
    """An account before and after an administrator's edit (the edited fields only)."""

    user: UserSummary
    before: dict[str, Any]
    after: dict[str, Any]


class AccountAdmin(Protocol):
    """Editing single accounts on behalf of an administrator."""

    def update_account(self, user_id: str, changes: dict[str, Any]) -> AccountChange:
        """Change ``name``, ``college`` and/or ``email_verified`` under the same rules as the account's own
        profile page. Un-verifying signs the account out everywhere: it can no longer sign in."""

    def create_account(self, *, name: str, email: str, college: str, invite: bool = True) -> tuple[UserSummary, bool]:
        """A new account without a usable password, and whether its invitation (a set-password link) was
        e-mailed. Raises ``Conflict`` when the address already has an account."""

    def send_password_reset(self, user_id: str) -> str:
        """E-mail a reset link and return the address it went to. Raises ``Conflict`` for a suspended account
        and ``UpstreamFailed`` when the message could not be handed over."""

    def revoke_session(self, user_id: str, session_ref: str) -> bool:
        """End one session, named by the ``id`` in ``UserDetail.sessions``; False when it is already gone."""
