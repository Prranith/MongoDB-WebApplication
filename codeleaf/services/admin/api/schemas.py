"""Request and response models for the admin console API (camelCase JSON).

Sections whose content is owned by another service (exam detail, job detail,
queue settings...) are passed through as sanitised JSON objects: their shape
is that service's ``*Admin`` contract, not the console's.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import ConfigDict, Field

from codeleaf.common.http.schema import ApiModel, PageOut
from codeleaf.common.load import ADAPTIVE_FIELDS
from codeleaf.contracts.identity import UserSummary
from codeleaf.services.admin.api.wire import next_cursor, to_wire
from codeleaf.services.admin.application.users import UserDossier, UserRow
from codeleaf.services.admin.domain.model import AuditEntry
from codeleaf.services.admin.domain.timeline import TimePage


# Auth ------------------------------------------------------------------------
class LoginIn(ApiModel):
    model_config = ConfigDict(str_strip_whitespace=False)  # passwords are taken verbatim

    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=1024)


class AdminOut(ApiModel):
    email: str
    role: str


class SessionOut(ApiModel):
    admin: AdminOut
    csrf_token: str
    expires_at: datetime


# Users -----------------------------------------------------------------------
class UserOut(ApiModel):
    id: str
    name: str
    email: str
    college: str = ""
    status: str
    created_at: datetime | None = None

    @classmethod
    def of(cls, user: UserSummary) -> UserOut:
        return cls(id=user.id, name=user.name, email=user.email, college=user.college, status=user.status,
                   created_at=user.created_at)


class UserRowOut(UserOut):
    """A user-list row: the account plus presence and the last 7 days of traffic."""

    avatar: str = ""             # a small data URL; "" when there is none or it is too large for a list
    has_avatar: bool = False
    providers: list[str] = Field(default_factory=list)
    email_verified: bool | None = None   # None: identity did not report activity
    active_sessions: int = 0
    online: bool = False
    last_seen_at: datetime | None = None
    requests_7d: int = Field(0, alias="requests7d")
    failures_7d: int = Field(0, alias="failures7d")
    last_request_at: datetime | None = None

    @classmethod
    def of_row(cls, row: UserRow) -> UserRowOut:
        a = row.activity
        return cls(**UserOut.of(row.user).model_dump(), avatar=a.avatar if a else "",
                   has_avatar=a.has_avatar if a else False, providers=list(a.providers) if a else [],
                   email_verified=a.email_verified if a else None, active_sessions=a.active_sessions if a else 0,
                   online=row.online, last_seen_at=row.last_seen_at, requests7d=row.requests_7d,
                   failures7d=row.failures_7d, last_request_at=row.last_request_at)


class UserDetailOut(ApiModel):
    user: UserOut
    profile: dict[str, Any]
    sessions: list[dict[str, Any]]
    auth_events: list[dict[str, Any]]
    exams_hosted: list[dict[str, Any]] | None = None   # None: exam service not enabled
    exams_joined: list[dict[str, Any]] | None = None
    meetings: list[dict[str, Any]] | None = None       # None: meeting service not enabled
    jobs: list[dict[str, Any]] | None = None           # None: jobs service not enabled
    activity: list[dict[str, Any]]
    totals: dict[str, int] = Field(default_factory=dict)  # requests7d, failures7d

    @classmethod
    def of(cls, dossier: UserDossier) -> UserDetailOut:
        d = dossier.detail
        exams = dossier.exams
        return cls(user=UserOut.of(d.user), profile=to_wire(d.profile), sessions=to_wire(d.sessions),
                   auth_events=to_wire(d.auth_events),
                   exams_hosted=to_wire(exams.get("hosted", [])) if exams is not None else None,
                   exams_joined=to_wire(exams.get("joined", [])) if exams is not None else None,
                   meetings=to_wire(dossier.meetings) if dossier.meetings is not None else None,
                   jobs=to_wire(dossier.jobs) if dossier.jobs is not None else None,
                   activity=to_wire(dossier.activity), totals=dict(dossier.totals))


class StatusIn(ApiModel):
    status: Literal["active", "suspended"]


class RevokedOut(ApiModel):
    revoked: int


class UserPageOut(PageOut[UserRowOut]):
    matched: int | None = None   # accounts that fit the search and filters (counted up to a bound)


# Generic pages and documents -------------------------------------------------
class TimePageOut(ApiModel):
    """Newest first. Pass ``nextCursor`` back as ``cursor`` for older rows."""

    items: list[dict[str, Any]]
    next_cursor: str | None = None

    @classmethod
    def of(cls, page: TimePage) -> TimePageOut:
        return cls(items=to_wire(page.items), next_cursor=next_cursor(page.next_before, page.next_id))


# Rate limits -----------------------------------------------------------------
class RuleIn(ApiModel):
    burst: int = Field(ge=1, le=100)
    every: float = Field(ge=0.5, le=600)


class RateLimitsPatchIn(ApiModel):
    enabled: bool | None = None
    rules: dict[str, RuleIn | None] | None = Field(
        default=None, description="Rule name to new values; null resets that rule to its default.")
    adaptive: dict[str, bool | float | None] | None = Field(
        default=None, description="How limits follow the load: enabled, floor, ceiling, quietBelow, busyAbove, "
                                  "veryBusyAbove, queueWaitSeconds, requestsPerMinute, maxWaitSeconds. "
                                  "null resets one setting, or all of them.")

    def rule_changes(self) -> dict[str, dict[str, Any] | None] | None:
        if self.rules is None:
            return None
        return {name: (rule.model_dump() if rule is not None else None) for name, rule in self.rules.items()}

    def adaptive_changes(self) -> dict[str, Any] | None:
        """The settings to change; ``"adaptive": null`` resets every one. None when the body has no ``adaptive``."""
        if "adaptive" not in self.model_fields_set:
            return None
        return dict.fromkeys(ADAPTIVE_FIELDS) if self.adaptive is None else self.adaptive


# Audit -----------------------------------------------------------------------
class AuditEntryOut(ApiModel):
    admin_email: str
    role: str
    action: str
    target: str
    outcome: str
    metadata: dict[str, Any]
    correlation_id: str
    created_at: datetime

    @classmethod
    def of(cls, entry: AuditEntry) -> AuditEntryOut:
        return cls(admin_email=entry.admin_email, role=entry.role, action=entry.action, target=entry.target,
                   outcome=entry.outcome.value, metadata=to_wire(entry.metadata),
                   correlation_id=entry.correlation_id, created_at=entry.created_at)


class AuditOut(ApiModel):
    admin: list[AuditEntryOut]
    auth: list[dict[str, Any]] | None = None  # None: identity service not enabled
