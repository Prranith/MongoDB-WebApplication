"""VerificationCodeIssuer and PendingSignup.with_new_code."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.contracts.notification import DeliveryFailed
from codeleaf.services.identity.application.tokens import TokenDigests
from codeleaf.services.identity.application.verification_codes import OtpPolicy, VerificationCodeIssuer
from codeleaf.services.identity.domain.errors import EmailUnavailable
from codeleaf.services.identity.domain.model import PendingSignup

T0 = datetime(2026, 1, 1, tzinfo=UTC)


class _Secrets:
    def verification_code(self) -> str:
        return "123456"


class _Emails:
    def __init__(self, fail: bool = False) -> None:
        self.fail = fail
        self.sent: list[tuple] = []

    def send_verification_code(self, email: str, name: str, code: str, *, ttl_minutes: int) -> None:
        if self.fail:
            raise DeliveryFailed("smtp down")
        self.sent.append((email, name, code, ttl_minutes))


class _Pending:
    def __init__(self) -> None:
        self.saved: list[PendingSignup] = []

    def save(self, pending: PendingSignup) -> None:
        self.saved.append(pending)


def _issuer(emails: _Emails, pending: _Pending) -> VerificationCodeIssuer:
    return VerificationCodeIssuer(secrets=_Secrets(), digests=TokenDigests("k"), emails=emails,
                                  otp=OtpPolicy(ttl=timedelta(minutes=10), max_attempts=5), pending=pending,
                                  clock=FrozenClock(T0.timestamp()))


def test_with_new_code_resets_attempts_and_keeps_first_creation_time() -> None:
    created = T0 - timedelta(hours=1)
    old = PendingSignup("a@x.io", "Ada", "IIT", "pw", "old", attempts=4, created_at=created, expires_at=T0)

    fresh = old.with_new_code("new", T0, timedelta(minutes=10))

    assert (fresh.otp_hash, fresh.attempts, fresh.created_at) == ("new", 0, created)
    assert fresh.expires_at == T0 + timedelta(minutes=10)
    assert PendingSignup("a@x.io", "Ada", "", "pw", "").with_new_code("h", T0, timedelta(1)).created_at == T0


def test_issue_sends_then_stores_the_code_digest() -> None:
    emails, pending = _Emails(), _Pending()

    _issuer(emails, pending).issue(PendingSignup("a@x.io", "Ada", "IIT", "pw", ""))

    assert emails.sent == [("a@x.io", "Ada", "123456", 10)]
    [saved] = pending.saved
    assert saved.otp_hash == TokenDigests("k").verification_code("a@x.io", "123456")
    assert saved.expires_at == T0 + timedelta(minutes=10)


def test_failed_delivery_stores_nothing() -> None:
    pending = _Pending()

    with pytest.raises(EmailUnavailable):
        _issuer(_Emails(fail=True), pending).issue(PendingSignup("a@x.io", "Ada", "IIT", "pw", ""))

    assert pending.saved == []
