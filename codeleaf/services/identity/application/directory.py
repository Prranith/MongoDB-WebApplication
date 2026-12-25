"""Identity as seen by other services: ``UserDirectory`` and ``IdentityAdmin``."""

from __future__ import annotations

from dataclasses import asdict
from datetime import timedelta
from typing import Any

from codeleaf.common.clock import Clock, iso
from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.common.pagination import clamp_limit, decode_cursor, trim_overfetch
from codeleaf.contracts.identity import AccountActivity, UserDetail, UserListPage, UserSummary
from codeleaf.services.identity.application.deletion import AccountDeletion
from codeleaf.services.identity.application.ports import (
    AuthEventLog,
    PendingSignupRepository,
    SessionActivity,
    SessionRevoker,
    UserRepository,
    UserSearch,
)
from codeleaf.services.identity.domain.model import AuthEvent, ClientInfo, Session, User, UserStatus


def summary_of(user: User) -> UserSummary:
    return UserSummary(id=user.id, name=user.display_name, email=user.email, college=user.college,
                       status=user.status.value, created_at=user.created_at)


class UserDirectoryService:
    """``contracts.identity.UserDirectory``: account summaries for other services."""

    def __init__(self, users: UserRepository, search: UserSearch) -> None:
        self._users = users
        self._search = search

    def get(self, user_id: str) -> UserSummary | None:
        user = self._users.get(user_id)
        return summary_of(user) if user else None

    def get_many(self, user_ids: list[str]) -> dict[str, UserSummary]:
        return {uid: summary_of(user) for uid, user in self._search.get_many(list(user_ids)).items()}


class IdentityAdminService:
    """``contracts.identity.IdentityAdmin``: the operators' view over the account and session read models."""

    _ADMIN = ClientInfo(ip="admin", user_agent="admin-console")
    #: Avatars larger than this are left out of user lists (the detail page still has them).
    LIST_AVATAR_MAX = 120_000
    ONLINE_WINDOW = timedelta(minutes=10)
    NEW_USER_WINDOW = timedelta(hours=24)

    def __init__(self, *, users: UserRepository, search: UserSearch, sessions: SessionRevoker,
                 activity: SessionActivity, pending: PendingSignupRepository, auth_events: AuthEventLog,
                 deletion: AccountDeletion, clock: Clock) -> None:
        self._users = users
        self._search = search
        self._sessions = sessions
        self._activity = activity
        self._pending = pending
        self._auth_events = auth_events
        self._deletion = deletion
        self._clock = clock

    def list_users(self, *, query: str = "", status: str = "", cursor: str | None = None,
                   limit: int = 50) -> UserListPage:
        wanted = _status(status) if status else None
        size = clamp_limit(limit, default=50, maximum=200)
        after = (decode_cursor(cursor) or {}).get("after")
        # Newest accounts first, as the operations console always listed them.
        found = self._search.search(query.strip()[:120], after=str(after) if after else None, limit=size + 1,
                                    status=wanted, match_email=True, newest_first=True)
        items, next_cursor = trim_overfetch(found, size, lambda user: {"after": user.id})
        return UserListPage(items=[summary_of(u) for u in items], next_cursor=next_cursor,
                            total=self._search.count(wanted))

    def user_detail(self, user_id: str) -> UserDetail | None:
        user = self._users.get(user_id)
        if user is None:
            return None
        profile = {"college": user.college, "bio": user.bio, "phone": user.phone, "avatar": user.avatar,
                   "links": [asdict(link) for link in user.links], "emailVerified": user.email_verified,
                   "providers": list(user.providers), "updatedAt": iso(user.updated_at),
                   "preferences": {"emailNotifications": user.preferences.email_notifications,
                                   "assessmentReminders": user.preferences.assessment_reminders,
                                   "profileVisibility": user.preferences.profile_visibility.value}}
        return UserDetail(user=summary_of(user), profile=profile,
                          sessions=[_session_view(s) for s in self._activity.list_for_user(user.id)],
                          auth_events=[_event_view(e) for e in self._auth_events.recent(limit=50, user_id=user.id)])

    def revoke_sessions(self, user_id: str) -> int:
        return self._sessions.revoke_user(user_id)

    def set_status(self, user_id: str, status: str) -> UserSummary:
        """Change the account's status. Suspending signs the account out everywhere.

        This is the single owner of that rule: callers (such as the operations
        console) must not revoke sessions again themselves.
        """
        user = self._users.set_status(user_id, _status(status), self._clock.now())
        if user is None:
            raise NotFound("User not found")
        if not user.is_active:
            self._sessions.revoke_user(user.id)
        return summary_of(user)

    def delete_user(self, user_id: str) -> None:
        self._deletion.delete(user_id, self._ADMIN, reason="admin")

    def recent_auth_events(self, limit: int = 300) -> list[dict[str, Any]]:
        return [_event_view(e) for e in self._auth_events.recent(limit=clamp_limit(limit, default=300))]

    def stats(self) -> dict[str, int]:
        now = self._clock.now()
        return {"users": self._search.count(), "activeUsers": self._search.count(UserStatus.ACTIVE),
                "suspendedUsers": self._search.count(UserStatus.SUSPENDED),
                "pendingSignups": self._pending.count(),
                "activeSessions": self._activity.count_active(now),
                "onlineUsers": self._activity.count_seen_since(now - self.ONLINE_WINDOW),
                "newUsers24h": self._search.count_created_since(now - self.NEW_USER_WINDOW)}

    def account_activity(self, user_ids: list[str]) -> dict[str, AccountActivity]:
        wanted = [u for u in dict.fromkeys(user_ids) if u][:500]
        users = self._search.get_many(wanted)
        sessions = self._activity.activity_for_users(list(users), self._clock.now())
        found = {}
        for user_id, user in users.items():
            count, last_seen = sessions.get(user_id, (0, None))
            small = len(user.avatar) <= self.LIST_AVATAR_MAX
            found[user_id] = AccountActivity(
                user_id=user_id, name=user.display_name, email=user.email,
                avatar=user.avatar if small else "", has_avatar=bool(user.avatar),
                providers=tuple(user.providers), email_verified=user.email_verified,
                active_sessions=count, last_seen_at=last_seen)
        return found


def _status(raw: str) -> UserStatus:
    try:
        return UserStatus(raw)
    except ValueError as exc:
        raise ValidationFailed("status must be 'active' or 'suspended'") from exc


def _session_view(session: Session) -> dict[str, Any]:
    return {"id": session.id[:12], "createdAt": iso(session.created_at), "lastSeenAt": iso(session.last_seen_at),
            "expiresAt": iso(session.expires_at), "ip": session.ip, "userAgent": session.user_agent}


def _event_view(event: AuthEvent) -> dict[str, Any]:
    return {"kind": event.kind.value, "userId": event.user_id, "success": event.success, "reason": event.reason,
            "ip": event.ip, "userAgent": event.user_agent, "createdAt": iso(event.created_at)}
