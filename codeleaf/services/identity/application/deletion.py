"""Removing an account and everything identity keeps about it."""

from __future__ import annotations

from codeleaf.common.errors import NotFound
from codeleaf.common.events import EventBus
from codeleaf.contracts.events import UserDeleted
from codeleaf.services.identity.application.audit import AuthAudit
from codeleaf.services.identity.application.ports import (
    PasswordResetRepository,
    PendingSignupRepository,
    SessionRevoker,
    UserRepository,
)
from codeleaf.services.identity.domain.model import AuthEventKind, ClientInfo


class AccountDeletion:
    def __init__(self, *, users: UserRepository, sessions: SessionRevoker, pending: PendingSignupRepository,
                 resets: PasswordResetRepository, audit: AuthAudit, events: EventBus) -> None:
        self._users = users
        self._sessions = sessions
        self._pending = pending
        self._resets = resets
        self._audit = audit
        self._events = events

    def delete(self, user_id: str, client: ClientInfo, *, reason: str = "self") -> None:
        user = self._users.get(user_id)
        if user is None or not self._users.delete(user.id):
            raise NotFound("Account not found")
        self._sessions.revoke_user(user.id)
        # Short-lived records are keyed by email, not by user id.
        self._pending.delete(user.email)
        self._resets.delete_for(user.email)
        self._audit.record(AuthEventKind.ACCOUNT_DELETED, client, user_id=user.id, reason=reason)
        self._events.publish(UserDeleted(user_id=user.id, email=user.email))
