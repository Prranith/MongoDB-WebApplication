"""Administrator sign-in, session checks and CSRF verification."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from codeleaf.common.clock import Clock
from codeleaf.common.ids import constant_time_equals, hmac_hex, secure_token, sha256_hex
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.ports import AccountDirectory, PasswordVerifier, SessionStore
from codeleaf.services.admin.domain.errors import (
    AdminAuthRequired,
    AdminCsrfFailed,
    AdminNotConfigured,
    InvalidAdminCredentials,
)
from codeleaf.services.admin.domain.model import AdminActor, AdminSession, Outcome, SessionPolicy


@dataclass(frozen=True)
class SignedIn:
    """The result of a successful sign-in. ``token`` goes into the cookie only."""

    session: AdminSession
    token: str
    csrf_token: str


class AdminAuthService:
    def __init__(self, accounts: AccountDirectory, passwords: PasswordVerifier, sessions: SessionStore,
                 auditor: Auditor, clock: Clock, *, policy: SessionPolicy, csrf_secret: str,
                 token_factory: Callable[[], str] = lambda: secure_token(48)) -> None:
        self._accounts = accounts
        self._passwords = passwords
        self._sessions = sessions
        self._auditor = auditor
        self._clock = clock
        self._policy = policy
        self._csrf_secret = csrf_secret
        self._new_token = token_factory

    def sign_in(self, email: str, password: str, *, correlation_id: str = "") -> SignedIn:
        if not self._accounts.is_configured():
            raise AdminNotConfigured()
        email = email.strip().lower()
        account = self._accounts.find(email)
        # An unknown e-mail is still checked against a real hash, so a wrong
        # address costs as much time as a wrong password and reveals nothing.
        reference = account.password_hash if account else self._accounts.reference_hash()
        valid = self._passwords.verify(reference, password)
        if account is None or not valid:
            self._auditor.record_attempt(email, "admin.sign_in", outcome=Outcome.FAILED,
                                         correlation_id=correlation_id)
            raise InvalidAdminCredentials()

        token = self._new_token()
        now = self._clock.now()
        csrf = self.csrf_token_for(token)
        session = AdminSession(token_hash=sha256_hex(token), email=account.email, role=account.role,
                               csrf_hash=sha256_hex(csrf), created_at=now, last_seen_at=now,
                               expires_at=now + self._policy.ttl)
        self._sessions.create(session)
        self._auditor.record(AdminActor(account.email, account.role, correlation_id), "admin.sign_in",
                             target=account.email)
        return SignedIn(session=session, token=token, csrf_token=csrf)

    def authenticate(self, token: str | None) -> AdminSession:
        """The active session for a cookie token, or :class:`AdminAuthRequired`."""
        if not token:
            raise AdminAuthRequired()
        now = self._clock.now()
        session = self._sessions.find_active(sha256_hex(token), now)
        if session is None:
            raise AdminAuthRequired("Your administrator session has expired; sign in again")
        if session.needs_touch(now, self._policy.touch_interval):
            self._sessions.touch(session.token_hash, now)
        return session

    def verify_csrf(self, session: AdminSession, supplied: str | None) -> None:
        if not supplied or not constant_time_equals(sha256_hex(supplied), session.csrf_hash):
            raise AdminCsrfFailed()

    def csrf_token_for(self, token: str) -> str:
        """The CSRF token bound to a session token.

        Derived (HMAC with the server secret) rather than random, so a page
        reload can recover it from ``GET auth/session`` without the server
        ever storing it in clear: the record keeps only its hash.
        """
        return hmac_hex(self._csrf_secret, f"admin-csrf:{token}")

    def sign_out(self, token: str, actor: AdminActor) -> None:
        self._sessions.delete(sha256_hex(token))
        self._auditor.record(actor, "admin.sign_out", target=actor.email)
