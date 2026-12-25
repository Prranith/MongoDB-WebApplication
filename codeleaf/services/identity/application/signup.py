"""Sign-up with email ownership proof.

Nothing is written to ``users`` until the emailed 6-digit code is confirmed:
the request lives in ``pending_signups`` (expiring) meanwhile. Issuing and
re-issuing the code is delegated to :class:`VerificationCodeIssuer`.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from codeleaf.common.clock import Clock
from codeleaf.common.errors import NotFound
from codeleaf.common.events import EventBus
from codeleaf.common.ids import constant_time_equals
from codeleaf.services.identity.application.audit import AuthAudit
from codeleaf.services.identity.application.colleges import CollegeDirectory
from codeleaf.services.identity.application.event_factory import user_registered
from codeleaf.services.identity.application.ports import (
    PasswordHasher,
    PendingSignupRepository,
    SessionIssuer,
    UserRepository,
)
from codeleaf.services.identity.application.tokens import TokenDigests
from codeleaf.services.identity.application.verification_codes import OtpPolicy, VerificationCodeIssuer
from codeleaf.services.identity.domain.errors import (
    AccountExists,
    InvalidVerificationCode,
    VerificationExpired,
)
from codeleaf.services.identity.domain.model import AuthEventKind, ClientInfo, NewUser, PendingSignup, User
from codeleaf.services.identity.domain.policies import (
    PasswordPolicy,
    normalize_email,
    valid_code,
    valid_college,
    valid_email,
    valid_name,
)


@dataclass(frozen=True)
class SignupRequest:
    name: str
    email: str
    password: str
    college: str


class SignupService:
    def __init__(self, *, users: UserRepository, pending: PendingSignupRepository, hasher: PasswordHasher,
                 password_policy: PasswordPolicy, otp: OtpPolicy, digests: TokenDigests,
                 codes: VerificationCodeIssuer, sessions: SessionIssuer, colleges: CollegeDirectory,
                 audit: AuthAudit, events: EventBus, clock: Clock) -> None:
        self._users = users
        self._pending = pending
        self._hasher = hasher
        self._passwords = password_policy
        self._otp = otp
        self._digests = digests
        self._codes = codes
        self._sessions = sessions
        self._colleges = colleges
        self._audit = audit
        self._events = events
        self._clock = clock

    def start(self, request: SignupRequest) -> str:
        """Validate, email a code, then remember the request. Returns the normalised email."""
        name = valid_name(request.name)
        email = valid_email(request.email)
        college = valid_college(request.college)
        password = self._passwords.check(request.password)
        if self._users.exists(email):
            raise AccountExists("An account with this email already exists.")
        password_hash = self._hasher.hash(password)
        self._codes.issue(PendingSignup(email=email, name=name, college=college, password_hash=password_hash,
                                        otp_hash=""))
        self._colleges.remember(college)
        return email

    def resend(self, raw_email: str) -> None:
        email = normalize_email(raw_email)
        pending = self._pending.get(email)
        if pending is None:
            raise NotFound("No pending verification was found. Please sign up again.")
        self._codes.issue(replace(pending, email=email))

    def verify(self, raw_email: str, raw_code: str, client: ClientInfo) -> tuple[User, str]:
        """Confirm the code, create the account and sign it in. Returns (user, session token)."""
        email = normalize_email(raw_email)
        code = valid_code(raw_code)
        pending = self._pending.get(email)
        now = self._clock.now()
        if (pending is None or pending.expires_at is None or pending.expires_at <= now
                or pending.attempts >= self._otp.max_attempts):
            raise VerificationExpired("This verification code is expired or locked. Request a new code.")
        if not constant_time_equals(pending.otp_hash, self._digests.verification_code(email, code)):
            self._pending.record_failed_attempt(email)
            remaining = max(0, self._otp.max_attempts - pending.attempts - 1)
            raise InvalidVerificationCode("Incorrect verification code.", details={"attemptsRemaining": remaining})
        user = self._users.create(NewUser(email=email, name=pending.name, college=pending.college,
                                          password_hash=pending.password_hash), now)
        self._pending.delete(email)
        token = self._sessions.open(user, client)
        self._audit.record(AuthEventKind.SIGNUP, client, user_id=user.id)
        self._events.publish(user_registered(user_id=user.id, email=user.email, name=user.name, at=now))
        return user, token
