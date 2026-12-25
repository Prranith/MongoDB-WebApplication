"""Issuing the 6-digit email verification code for a pending sign-up.

:class:`VerificationCodeIssuer` owns the "new code -> send -> hash -> store with
a fresh expiry" sequence that both starting a sign-up and resending a code use
(Extract Class; the issuer is a small Command-style collaborator of
``SignupService``).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from codeleaf.common.clock import Clock
from codeleaf.common.logging import get_logger
from codeleaf.contracts.notification import DeliveryFailed
from codeleaf.services.identity.application.account_emails import AccountEmails
from codeleaf.services.identity.application.ports import PendingSignupRepository, SecretGenerator
from codeleaf.services.identity.application.tokens import TokenDigests
from codeleaf.services.identity.domain.errors import EmailUnavailable
from codeleaf.services.identity.domain.model import PendingSignup

log = get_logger(__name__)


@dataclass(frozen=True)
class OtpPolicy:
    ttl: timedelta
    max_attempts: int

    @property
    def ttl_minutes(self) -> int:
        return int(self.ttl.total_seconds() // 60)


class VerificationCodeIssuer:
    """Emails a new code for a pending sign-up, then stores the request with that code's digest."""

    def __init__(self, *, secrets: SecretGenerator, digests: TokenDigests, emails: AccountEmails, otp: OtpPolicy,
                 pending: PendingSignupRepository, clock: Clock) -> None:
        self._secrets = secrets
        self._digests = digests
        self._emails = emails
        self._otp = otp
        self._pending = pending
        self._clock = clock

    def issue(self, base: PendingSignup) -> None:
        """Send first: if delivery fails nothing is stored, so no record exists that could never be confirmed."""
        code = self._secrets.verification_code()
        self._send(base.email, base.name, code)
        now = self._clock.now()
        self._pending.save(base.with_new_code(self._digests.verification_code(base.email, code), now, self._otp.ttl))

    def _send(self, email: str, name: str, code: str) -> None:
        try:
            self._emails.send_verification_code(email, name, code, ttl_minutes=self._otp.ttl_minutes)
        except DeliveryFailed as exc:
            log.error("verification_email_failed", error=str(exc)[:200])
            raise EmailUnavailable(
                "We couldn't send the verification email right now. Please try again in a few minutes.") from exc
