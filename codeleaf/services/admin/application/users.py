"""Console use cases for user accounts (backed by ``IdentityAdmin``)."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.contracts.identity import AccountActivity, UserDetail, UserFilter, UserSummary
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.best_effort import best_effort
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.ports import RequestHistory
from codeleaf.services.admin.domain.model import AdminActor
from codeleaf.services.admin.domain.timeline import parse_moment

USER_STATUSES = ("active", "suspended")
#: A user counts as online when they used a session or made a request this recently.
ONLINE_WINDOW = timedelta(minutes=10)
ACTIVITY_WINDOW = timedelta(days=7)


@dataclass(frozen=True)
class UserRow:
    """One row of the console's user list: the account plus presence and recent traffic."""

    user: UserSummary
    activity: AccountActivity | None = None
    requests_7d: int = 0
    failures_7d: int = 0
    last_request_at: datetime | None = None
    online: bool = False

    @property
    def last_seen_at(self) -> datetime | None:
        moments = [m for m in (self.activity.last_seen_at if self.activity else None, self.last_request_at) if m]
        return max(moments) if moments else None


@dataclass(frozen=True)
class UserRows:
    items: list[UserRow]
    next_cursor: str | None
    total: int | None = None
    matched: int | None = None


@dataclass(frozen=True)
class UserDossier:
    """Everything the console shows about one user, gathered across services.

    ``exams`` / ``meetings`` are None when that service is not enabled.
    """

    detail: UserDetail
    exams: dict[str, list[dict[str, Any]]] | None = None
    meetings: list[dict[str, Any]] | None = None
    activity: list[dict[str, Any]] = field(default_factory=list)
    jobs: list[dict[str, Any]] | None = None
    totals: dict[str, int] = field(default_factory=dict)


class UserAdministration:
    ACTIVITY_LIMIT = 50
    JOBS_LIMIT = 50

    def __init__(self, collaborators: Collaborators, requests: RequestHistory, auditor: Auditor,
                 clock: Clock) -> None:
        self._c = collaborators
        self._requests = requests
        self._auditor = auditor
        self._clock = clock

    def list(self, *, query: str = "", status: str = "", cursor: str | None = None, limit: int = 50,
             filters: UserFilter | None = None, sort: str = "newest") -> UserRows:
        """A page of accounts with avatar, provider, verification, sessions, presence and 7-day traffic."""
        if status and status not in USER_STATUSES:
            raise ValidationFailed("status must be active or suspended")
        identity = self._c.identity.require()
        page = identity.list_users(query=query[:80], status=status, cursor=cursor, limit=limit, filters=filters,
                                   sort=sort)
        ids = [u.id for u in page.items]
        activity = self._c.identity.query(lambda found: found.account_activity(ids), {}) if ids else {}
        now = self._clock.now()
        traffic = self._safe_stats([f"user:{uid}" for uid in ids], since=now - ACTIVITY_WINDOW)
        rows = []
        for user in page.items:
            stats = traffic.get(f"user:{user.id}", {})
            row = UserRow(user=user, activity=activity.get(user.id), requests_7d=int(stats.get("requests", 0)),
                          failures_7d=int(stats.get("failures", 0)), last_request_at=parse_moment(stats.get("last")))
            seen = row.last_seen_at
            rows.append(replace(row, online=bool(seen and now - seen <= ONLINE_WINDOW)))
        return UserRows(items=rows, next_cursor=page.next_cursor, total=page.total, matched=page.matched)

    def dossier(self, user_id: str) -> UserDossier:
        detail = self._c.identity.require().user_detail(user_id)
        if detail is None:
            raise NotFound("User not found")
        subject = f"user:{user_id}"
        stats = self._safe_stats([subject], since=self._clock.now() - ACTIVITY_WINDOW).get(subject, {})
        return UserDossier(
            detail=detail,
            exams=self._c.exams.query(lambda exams: exams.exams_of_user(user_id), None),
            meetings=self._c.meetings.query(lambda meetings: meetings.meetings_of_user(user_id), None),
            activity=self._safe_activity(user_id),
            jobs=self._c.jobs.query(lambda jobs: jobs.recent(owner=subject, limit=self.JOBS_LIMIT), None),
            totals={"requests7d": int(stats.get("requests", 0)), "failures7d": int(stats.get("failures", 0))},
        )

    def revoke_sessions(self, actor: AdminActor, user_id: str) -> int:
        identity = self._c.identity.require()
        return self._auditor.perform(actor, "user.revoke_sessions", user_id,
                                     lambda: identity.revoke_sessions(user_id),
                                     describe=lambda revoked: {"sessions": revoked})

    def set_status(self, actor: AdminActor, user_id: str, status: str) -> UserSummary:
        if status not in USER_STATUSES:
            raise ValidationFailed("status must be active or suspended")
        identity = self._c.identity.require()
        # Identity owns "a suspended account is signed out everywhere": no second revoke here.
        before = identity.user_detail(user_id)
        return self._auditor.perform(
            actor, "user.set_status", user_id, lambda: identity.set_status(user_id, status),
            metadata={"status": status, **({"before": {"status": before.user.status}} if before else {})})

    def delete(self, actor: AdminActor, user_id: str) -> None:
        identity = self._c.identity.require()
        self._auditor.perform(actor, "user.delete", user_id, lambda: identity.delete_user(user_id))

    def _safe_stats(self, subjects: list[str], *, since: datetime) -> dict[str, dict[str, Any]]:
        if not subjects:
            return {}
        return best_effort(lambda: self._requests.subject_stats(subjects, since=since), {}, section="user_traffic")

    def _safe_activity(self, user_id: str) -> list[dict[str, Any]]:
        return best_effort(lambda: self._requests.subject_activity(f"user:{user_id}", limit=self.ACTIVITY_LIMIT),
                           [], section="user_activity")
