"""``contracts.identity.AccountAdmin``: an administrator editing one account.

The rules are the account owner's own (name, college, unique e-mail address);
what an administrator adds is acting without the owner's password.
"""

from __future__ import annotations

from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.errors import Conflict, NotFound, UpstreamFailed, ValidationFailed
from codeleaf.common.events import EventBus
from codeleaf.common.logging import get_logger
from codeleaf.contracts.identity import AccountChange, UserSummary
from codeleaf.contracts.notification import DeliveryFailed
from codeleaf.services.identity.application.audit import AuthAudit
from codeleaf.services.identity.application.colleges import CollegeDirectory
from codeleaf.services.identity.application.directory import summary_of
from codeleaf.services.identity.application.event_factory import user_registered
from codeleaf.services.identity.application.passwords import PasswordService
from codeleaf.services.identity.application.ports import (
    PasswordHasher,
    SecretGenerator,
    SessionActivity,
    SingleSessionRevoker,
    UserRepository,
)
from codeleaf.services.identity.domain.model import AuthEventKind, ClientInfo, NewUser, User
from codeleaf.services.identity.domain.policies import ProfilePolicy, valid_college, valid_email, valid_name

log = get_logger(__name__)

EDITABLE = ("name", "college", "email_verified")
_ADMIN = ClientInfo(ip="admin", user_agent="admin-console")


class AccountAdminService:
    def __init__(self, *, users: UserRepository, activity: SessionActivity, sessions: SingleSessionRevoker,
                 passwords: PasswordService, policy: ProfilePolicy, colleges: CollegeDirectory, hasher: PasswordHasher,
                 secrets: SecretGenerator, audit: AuthAudit, events: EventBus, clock: Clock) -> None:
        self._users = users
        self._activity = activity
        self._sessions = sessions
        self._passwords = passwords
        self._policy = policy
        self._colleges = colleges
        self._hasher = hasher
        self._secrets = secrets
        self._audit = audit
        self._events = events
        self._clock = clock

    def update_account(self, user_id: str, changes: dict[str, Any]) -> AccountChange:
        unknown = sorted(set(changes) - set(EDITABLE))
        if unknown or not changes:
            raise ValidationFailed(f"Only {', '.join(EDITABLE)} can be changed", details={"fields": unknown})
        user = self._require(user_id)
        profile = self._policy.clean({k: v for k, v in changes.items() if k != "email_verified"}, user.preferences)
        updated: User | None = user
        if profile:
            if "college" in profile:
                self._colleges.remember(profile["college"])
            updated = self._users.update_profile(user_id, profile, self._clock.now())
        if "email_verified" in changes:
            updated = self._users.set_email_verified(user_id, bool(changes["email_verified"]), self._clock.now())
        if updated is None:
            raise NotFound("User not found")
        if not updated.can_sign_in:   # the rule for signing in no longer holds: open sessions end now
            self._sessions.revoke_user(user_id)
        return AccountChange(summary_of(updated), {k: getattr(user, k) for k in changes},
                             {k: getattr(updated, k) for k in changes})

    def create_account(self, *, name: str, email: str, college: str, invite: bool = True) -> tuple[UserSummary, bool]:
        name, email, college = valid_name(name), valid_email(email), valid_college(college)
        now = self._clock.now()
        # Nobody knows this password: the owner chooses one through the e-mailed link.
        unusable = self._hasher.hash(self._secrets.reset_token())
        user = self._users.create(NewUser(email=email, name=name, college=college, password_hash=unusable), now)
        self._colleges.remember(college)
        self._audit.record(AuthEventKind.SIGNUP, _ADMIN, user_id=user.id, reason="created_by_administrator")
        self._events.publish(user_registered(user_id=user.id, email=user.email, name=user.name, at=now))
        return summary_of(user), invite and self._invited(user)

    def _invited(self, user: User) -> bool:
        try:
            self._passwords.send_invitation(user)
        except DeliveryFailed as exc:   # the account stays; a reset link can be sent once mail works
            log.error("invitation_email_failed", error=str(exc)[:200])
            return False
        return True

    def send_password_reset(self, user_id: str) -> str:
        user = self._require(user_id)
        if not user.is_active:
            raise Conflict("This account is suspended. Reactivate it before sending a reset link.",
                           code="ACCOUNT_SUSPENDED")
        try:
            self._passwords.send_reset_link(user)
        except DeliveryFailed as exc:
            log.error("password_reset_email_failed", error=str(exc)[:200])
            raise UpstreamFailed("The e-mail could not be sent. Check the mail settings.",
                                 code="EMAIL_NOT_SENT") from exc
        return user.email

    def revoke_session(self, user_id: str, session_ref: str) -> bool:
        self._require(user_id)
        # The console only knows the start of a session's id; it is looked up among this user's sessions.
        found = next((s for s in self._activity.list_for_user(user_id)
                      if len(session_ref) >= 12 and s.id.startswith(session_ref)), None)
        return found is not None and self._sessions.revoke(found.id)

    def _require(self, user_id: str) -> User:
        user = self._users.get(user_id)
        if user is None:
            raise NotFound("User not found")
        return user
