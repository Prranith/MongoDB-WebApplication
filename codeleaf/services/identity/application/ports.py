"""What the identity use cases need from the outside world.

Accounts and sessions each have a write path and a separate read model:
:class:`UserRepository` / :class:`UserSearch` and :class:`SessionRepository` /
:class:`SessionActivity`. The read models serve the people search and the
operations console; sign-up, sign-in and session resolution never see them.

Use cases depend on the narrow session roles :class:`SessionIssuer` and
:class:`SessionRevoker` (Interface Segregation) rather than on the concrete
``SessionManager``, which satisfies both structurally.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

from codeleaf.services.identity.domain.model import (
    AuthEvent,
    ClientInfo,
    NewUser,
    PasswordReset,
    PendingSignup,
    Session,
    User,
    UserStatus,
)


@dataclass(frozen=True)
class UserQuestion:
    """What the operators' user list asks for: text and filters, and the order of the answer."""

    text: str = ""
    status: UserStatus | None = None
    verified: bool | None = None
    college: str = ""
    created_after: datetime | None = None
    created_before: datetime | None = None
    among: tuple[str, ...] | None = None   # only these ids (None: any)
    sort: str = "newest"                   # see contracts.identity.USER_SORTS


class UserRepository(Protocol):
    """Accounts by id or email, and their writes."""

    def get(self, user_id: str) -> User | None: ...

    def find_by_email(self, email: str) -> User | None: ...

    def exists(self, email: str) -> bool: ...

    def create(self, new_user: NewUser, now: datetime) -> User:
        """Insert a verified, active account. Raises ``AccountExists`` on a duplicate email."""

    def update_profile(self, user_id: str, changes: dict[str, Any], now: datetime) -> User | None: ...

    def set_password(self, user_id: str, password_hash: str, now: datetime) -> bool: ...

    def set_email_verified(self, user_id: str, verified: bool, now: datetime) -> User | None: ...

    def set_status(self, user_id: str, status: UserStatus, now: datetime) -> User | None: ...

    def delete(self, user_id: str) -> bool: ...


class UserSearch(Protocol):
    """Read model over accounts: the people search and the operators' user list."""

    def search(self, text: str, *, after: str | None, limit: int, status: UserStatus | None = UserStatus.ACTIVE,
               match_email: bool = False, newest_first: bool = False) -> list[User]:
        """Users matching ``text`` (name, college, bio; email too if asked), ordered by id
        (newest first if asked), after the ``after`` id (cursor). ``status=None`` means any status."""

    def find(self, question: UserQuestion, *, after: tuple[str, str] | None, limit: int) -> list[User]:
        """The operators' list: accounts that fit ``question`` in its order, after the ``(sort value, id)`` row."""

    def count_matching(self, question: UserQuestion, *, limit: int) -> int:
        """How many accounts fit, counting no further than ``limit``."""

    def get_many(self, user_ids: list[str]) -> dict[str, User]:
        """Users by id, as a list projection: ``password_hash`` and ``cover`` are empty, like ``search()``."""

    def count(self, status: UserStatus | None = None) -> int: ...

    def count_created_since(self, since: datetime) -> int:
        """Accounts created after ``since`` (any status)."""


class SessionIssuer(Protocol):
    """Opening and closing one session: what sign-up and sign-in need from the session manager."""

    def open(self, user: User, client: ClientInfo) -> str:
        """Start a session for ``user`` and return the token for the cookie."""

    def close(self, session_token: str) -> str | None:
        """End one session; returns its user id if it existed."""


class SessionRevoker(Protocol):
    """Signing an account out everywhere: what password, deletion and admin flows need."""

    def revoke_user(self, user_id: str, *, keep_token: str | None = None) -> int:
        """End every session of ``user_id`` except the one for ``keep_token``; returns how many ended."""


class SingleSessionRevoker(SessionRevoker, Protocol):
    """Ending one session by its stored id too: what operators need."""

    def revoke(self, session_id: str) -> bool: ...


class SessionRepository(Protocol):
    """The session write path used on every sign-in, request and sign-out."""

    def create(self, session: Session) -> None: ...

    def get(self, session_id: str) -> Session | None: ...

    def touch(self, session_id: str, at: datetime) -> None: ...

    def delete(self, session_id: str) -> Session | None: ...

    def delete_for_user(self, user_id: str, *, keep: str | None = None) -> list[str]:
        """Delete the user's sessions (except ``keep``) and return their ids."""


class SessionActivity(Protocol):
    """Read model over sessions for the operations console."""

    def list_for_user(self, user_id: str) -> list[Session]: ...

    def count_active(self, now: datetime) -> int: ...

    def activity_for_users(self, user_ids: list[str], now: datetime) -> dict[str, tuple[int, datetime | None]]:
        """user id -> (unexpired session count, latest ``lastSeenAt``) for users with sessions."""

    def count_seen_since(self, since: datetime) -> int:
        """Distinct users with session activity since ``since``."""

    def users_seen_since(self, since: datetime, *, limit: int) -> list[str]:
        """Their ids, at most ``limit``."""


class PendingSignupRepository(Protocol):
    def get(self, email: str) -> PendingSignup | None: ...

    def save(self, pending: PendingSignup) -> None:
        """Insert or replace the pending sign-up for ``pending.email``."""

    def record_failed_attempt(self, email: str) -> None: ...

    def delete(self, email: str) -> None: ...

    def count(self) -> int: ...


class PasswordResetRepository(Protocol):
    def replace_for(self, reset: PasswordReset) -> None:
        """Store ``reset`` as the only outstanding reset for its email."""

    def consume(self, token_hash: str, now: datetime) -> PasswordReset | None:
        """Atomically mark an unused, unexpired reset as used and return it."""

    def delete_for(self, email: str) -> None: ...


class AuthEventLog(Protocol):
    def record(self, event: AuthEvent) -> None: ...

    def recent(self, *, limit: int, user_id: str | None = None, until: datetime | None = None,
               since: datetime | None = None, kind: str = "", success: bool | None = None) -> list[AuthEvent]:
        """Newest first by ``(created_at, id)``; the time bounds are inclusive."""


class CollegeSource(Protocol):
    def names(self) -> list[str]:
        """The curated master list."""


class CollegeStore(Protocol):
    def names(self) -> list[str]:
        """Colleges added by users at sign-up or in their profile."""

    def remember(self, name: str, at: datetime) -> None: ...


class PasswordHasher(Protocol):
    def hash(self, password: str) -> str: ...

    def verify(self, stored_hash: str, password: str) -> bool: ...

    def needs_rehash(self, stored_hash: str) -> bool: ...


class SecretGenerator(Protocol):
    """Randomness, injected so flows are testable."""

    def session_token(self) -> str: ...

    def verification_code(self) -> str: ...

    def reset_token(self) -> str: ...
