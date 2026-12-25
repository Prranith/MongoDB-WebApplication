"""Signing in and out with email and password."""

from __future__ import annotations

from codeleaf.common.clock import Clock
from codeleaf.services.identity.application.audit import AuthAudit
from codeleaf.services.identity.application.ports import PasswordHasher, SessionIssuer, UserRepository
from codeleaf.services.identity.domain.errors import AccountSuspended, EmailNotVerified, InvalidCredentials
from codeleaf.services.identity.domain.model import AuthEventKind, ClientInfo, User
from codeleaf.services.identity.domain.policies import normalize_email

_INVALID = "Invalid email or password."


class LoginService:
    def __init__(self, *, users: UserRepository, hasher: PasswordHasher, sessions: SessionIssuer,
                 audit: AuthAudit, clock: Clock) -> None:
        self._users = users
        self._hasher = hasher
        self._sessions = sessions
        self._audit = audit
        self._clock = clock
        self._dummy_hash: str | None = None

    def login(self, raw_email: str, password: str, client: ClientInfo) -> tuple[User, str]:
        """Returns (user, session token). Account state is only revealed after a correct password."""
        user = self._users.find_by_email(normalize_email(raw_email))
        if user is None or not user.password_hash:
            self._hasher.verify(self._dummy(), password)  # same work as a real check: no user-enumeration timing
            self._fail(client, None, "invalid_credentials")
            raise InvalidCredentials(_INVALID)
        if not self._hasher.verify(user.password_hash, password):
            self._fail(client, user.id, "invalid_credentials")
            raise InvalidCredentials(_INVALID)
        if not user.is_active:
            self._fail(client, user.id, "suspended")
            raise AccountSuspended("This account is suspended. Contact support if you think this is a mistake.")
        if not user.email_verified:
            self._fail(client, user.id, "email_not_verified")
            raise EmailNotVerified("Verify your email before signing in.")
        if self._hasher.needs_rehash(user.password_hash):
            self._users.set_password(user.id, self._hasher.hash(password), self._clock.now())
        token = self._sessions.open(user, client)
        self._audit.record(AuthEventKind.LOGIN, client, user_id=user.id)
        return user, token

    def logout(self, session_token: str | None, client: ClientInfo) -> None:
        user_id = self._sessions.close(session_token or "")
        if user_id:
            self._audit.record(AuthEventKind.LOGOUT, client, user_id=user_id)

    def _fail(self, client: ClientInfo, user_id: str | None, reason: str) -> None:
        self._audit.record(AuthEventKind.LOGIN, client, user_id=user_id, success=False, reason=reason)

    def _dummy(self) -> str:
        if self._dummy_hash is None:
            self._dummy_hash = self._hasher.hash("codeleaf-timing-equaliser")
        return self._dummy_hash
