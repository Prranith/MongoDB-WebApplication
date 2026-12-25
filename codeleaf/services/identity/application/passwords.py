"""Forgotten-password reset and password change."""

from __future__ import annotations

from datetime import timedelta

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Unauthorized
from codeleaf.common.logging import get_logger
from codeleaf.contracts.notification import DeliveryFailed
from codeleaf.services.identity.application.account_emails import AccountEmails
from codeleaf.services.identity.application.audit import AuthAudit
from codeleaf.services.identity.application.ports import (
    PasswordHasher,
    PasswordResetRepository,
    SecretGenerator,
    SessionRevoker,
    UserRepository,
)
from codeleaf.services.identity.application.tokens import TokenDigests
from codeleaf.services.identity.domain.errors import IncorrectCurrentPassword, InvalidResetToken
from codeleaf.services.identity.domain.model import AuthEventKind, ClientInfo, PasswordReset
from codeleaf.services.identity.domain.policies import PasswordPolicy, normalize_email

log = get_logger(__name__)

_INVALID_LINK = "This password reset link is invalid or expired."


class PasswordService:
    def __init__(self, *, users: UserRepository, resets: PasswordResetRepository, hasher: PasswordHasher,
                 policy: PasswordPolicy, digests: TokenDigests, secrets: SecretGenerator, emails: AccountEmails,
                 sessions: SessionRevoker, audit: AuthAudit, clock: Clock, reset_ttl: timedelta) -> None:
        self._users = users
        self._resets = resets
        self._hasher = hasher
        self._policy = policy
        self._digests = digests
        self._secrets = secrets
        self._emails = emails
        self._sessions = sessions
        self._audit = audit
        self._clock = clock
        self._reset_ttl = reset_ttl

    def request_reset(self, raw_email: str) -> None:
        """Email a single-use reset link. Behaves the same whether or not the account exists."""
        email = normalize_email(raw_email)
        user = self._users.find_by_email(email)
        if user is None or not user.is_active:
            return
        token = self._secrets.reset_token()
        now = self._clock.now()
        self._resets.replace_for(PasswordReset(email=email, token_hash=self._digests.reset_token(token),
                                               created_at=now, expires_at=now + self._reset_ttl, used=False))
        try:
            self._emails.send_password_reset(email, user.display_name, self._emails.reset_link(token),
                                             ttl_minutes=int(self._reset_ttl.total_seconds() // 60))
        except DeliveryFailed as exc:
            # Not surfaced: an error here would tell the caller the account exists.
            log.error("password_reset_email_failed", error=str(exc)[:200])
            self._resets.delete_for(email)

    def reset(self, token: str, new_password: str, client: ClientInfo) -> None:
        password = self._policy.check(new_password, field="newPassword")  # before burning the token
        record = self._resets.consume(self._digests.reset_token((token or "").strip()), self._clock.now())
        if record is None:
            raise InvalidResetToken(_INVALID_LINK)
        user = self._users.find_by_email(record.email)
        if user is None or not user.is_active:
            raise InvalidResetToken(_INVALID_LINK)
        self._users.set_password(user.id, self._hasher.hash(password), self._clock.now())
        self._resets.delete_for(record.email)
        self._sessions.revoke_user(user.id)
        self._audit.record(AuthEventKind.PASSWORD_RESET, client, user_id=user.id)

    def change(self, user_id: str, current_password: str, new_password: str, *, current_session_token: str | None,
               client: ClientInfo) -> None:
        """Change the password and sign out every other session."""
        user = self._users.get(user_id)
        if user is None or not user.is_active:
            raise Unauthorized("Sign in to continue")
        if not user.password_hash or not self._hasher.verify(user.password_hash, current_password or ""):
            self._audit.record(AuthEventKind.PASSWORD_CHANGE, client, user_id=user.id, success=False,
                               reason="incorrect_current_password")
            raise IncorrectCurrentPassword(
                "Current password is incorrect.",
                details={"fields": [{"field": "currentPassword", "message": "Current password is incorrect."}]})
        password = self._policy.check(new_password, field="newPassword")
        self._users.set_password(user.id, self._hasher.hash(password), self._clock.now())
        self._sessions.revoke_user(user.id, keep_token=current_session_token)
        self._audit.record(AuthEventKind.PASSWORD_CHANGE, client, user_id=user.id)
