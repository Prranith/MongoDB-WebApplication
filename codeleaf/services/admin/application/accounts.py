"""Console use cases that edit accounts (backed by ``AccountAdmin`` and ``IdentityAdmin``)."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.contracts.identity import UserSummary
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.domain.model import AdminActor

BULK_ACTIONS = ("suspend", "activate", "sign_out")
MAX_BULK_USERS = 100


class AccountEditing:
    def __init__(self, collaborators: Collaborators, auditor: Auditor) -> None:
        self._c = collaborators
        self._auditor = auditor

    def update(self, actor: AdminActor, user_id: str, changes: Mapping[str, Any]) -> UserSummary:
        accounts = self._c.accounts.require()
        return self._auditor.perform(
            actor, "user.update", user_id, lambda: accounts.update_account(user_id, dict(changes)),
            metadata={"fields": sorted(changes)},
            describe=lambda change: {"before": change.before, "after": change.after}).user

    def create(self, actor: AdminActor, *, name: str, email: str, college: str,
               invite: bool) -> tuple[UserSummary, bool]:
        accounts = self._c.accounts.require()
        return self._auditor.perform(
            actor, "user.create", email.strip().lower(),
            lambda: accounts.create_account(name=name, email=email, college=college, invite=invite),
            describe=lambda made: {"userId": made[0].id, "invited": made[1],
                                   "after": {"name": made[0].name, "college": made[0].college}})

    def send_password_reset(self, actor: AdminActor, user_id: str) -> str:
        """E-mails a reset link; returns the address. The link itself is never shown to an administrator."""
        accounts = self._c.accounts.require()
        return self._auditor.perform(actor, "user.password_reset", user_id,
                                     lambda: accounts.send_password_reset(user_id))

    def sessions(self, user_id: str) -> list[dict[str, Any]]:
        detail = self._c.identity.require().user_detail(user_id)
        if detail is None:
            raise NotFound("User not found")
        return detail.sessions

    def revoke_session(self, actor: AdminActor, user_id: str, session_id: str) -> None:
        accounts = self._c.accounts.require()

        def revoke() -> None:
            if not accounts.revoke_session(user_id, session_id):
                raise NotFound("That session has already ended")

        self._auditor.perform(actor, "user.revoke_session", user_id, revoke, metadata={"session": session_id})

    def bulk(self, actor: AdminActor, action: str, user_ids: Sequence[str]) -> dict[str, Any]:
        if action not in BULK_ACTIONS:
            raise ValidationFailed(f"action must be one of {', '.join(BULK_ACTIONS)}")
        if not 1 <= len(user_ids) <= MAX_BULK_USERS:
            raise ValidationFailed(f"Choose between 1 and {MAX_BULK_USERS} users")
        identity = self._c.identity.require()
        if action == "sign_out":
            return self._auditor.perform_each(actor, "user.revoke_sessions", user_ids, identity.revoke_sessions,
                                              metadata={"bulk": True}).view()
        status = "suspended" if action == "suspend" else "active"
        return self._auditor.perform_each(actor, "user.set_status", user_ids,
                                          lambda user_id: identity.set_status(user_id, status),
                                          metadata={"status": status, "bulk": True}).view()
