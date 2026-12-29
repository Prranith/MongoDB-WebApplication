"""One searchable stream of what happened: administrators' actions, sign-ins and platform events.

Rows from every source look alike::

    {"id", "source": "admin" | "auth" | "platform", "at", "action", "target", "outcome",
     "actor": {"kind": "admin" | "user" | "system", "id", "name", "email"}, "details": {...}}

A row about an account also has "targetUser": {"name", "email"} while that account exists.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from codeleaf.common.errors import ValidationFailed
from codeleaf.services.admin.application.best_effort import best_effort
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.people import AccountNames
from codeleaf.services.admin.application.ports import AuditLog, PlatformEventLog
from codeleaf.services.admin.domain.model import AuditEntry, Outcome
from codeleaf.services.admin.domain.stream import SOURCES, EventPage, EventQuestion, Position, page_of
from codeleaf.services.admin.domain.timeline import parse_moment

AUTH_GROUP = "auth."
ABOUT_ACCOUNTS = ("user.", "account.", AUTH_GROUP)


class EventStream:
    def __init__(self, audit: AuditLog, platform: PlatformEventLog, collaborators: Collaborators,
                 names: AccountNames) -> None:
        self._audit = audit
        self._platform = platform
        self._c = collaborators
        self._names = names

    def page(self, question: EventQuestion, *, position: Position = Position(), limit: int = 50) -> EventPage:
        if question.source and question.source not in SOURCES:
            raise ValidationFailed(f"source must be one of {', '.join(SOURCES)}", details={"field": "source"})
        if question.outcome and question.outcome not in {o.value for o in Outcome}:
            raise ValidationFailed("outcome must be success, failed or denied", details={"field": "outcome"})
        asked = question.up_to(position.before)
        account = self._account_of(question.actor)
        size = limit + len(position.shown) + 1
        readers = {"admin": self._admin_events, "auth": self._auth_events, "platform": self._platform_events}
        sources = [reader(asked, account, size) for name, reader in readers.items() if question.source in ("", name)]
        page = page_of(sources, position, limit)
        self._name_people(page.items)
        return page

    # Sources ------------------------------------------------------------------------------
    def _admin_events(self, question: EventQuestion, _: str, limit: int) -> list[dict[str, Any]]:
        return [_admin_row(entry) for entry in self._audit.search(question, limit=limit)]

    def _auth_events(self, question: EventQuestion, account: str, limit: int) -> list[dict[str, Any]]:
        kind = question.action
        if kind and not kind.startswith(AUTH_GROUP) or question.outcome == Outcome.DENIED.value:
            return []
        people = {p for p in (account, question.target) if p}
        if len(people) > 1 or (question.actor and not account):
            return []   # a sign-in is always about the person signing in
        rows = self._c.identity.query(lambda identity: identity.recent_auth_events(
            limit, until=question.until, since=question.since, user_id=next(iter(people), ""),
            kind=kind.removeprefix(AUTH_GROUP),
            success=None if not question.outcome else question.outcome == Outcome.SUCCESS.value), [])
        return [row for row in map(_auth_row, rows) if row["at"] is not None]

    def _platform_events(self, question: EventQuestion, account: str, limit: int) -> list[dict[str, Any]]:
        if question.outcome not in ("", Outcome.SUCCESS.value) or (question.actor and not account):
            return []
        wanted = EventQuestion(actor=account, action=question.action, target=question.target, since=question.since,
                               until=question.until)
        return [_platform_row(r) for r in best_effort(lambda: self._platform.search(wanted, limit=limit), [],
                                                      section="platform_events")]

    # People -------------------------------------------------------------------------------
    def _account_of(self, actor: str) -> str:
        """The account id behind an ``actor`` filter; "" when it can only be an administrator."""
        if "@" not in actor:
            return actor
        page = self._c.identity.query(lambda identity: identity.list_users(query=actor, limit=5), None)
        return next((u.id for u in page.items if u.email.lower() == actor.lower()), "") if page else ""

    def _name_people(self, rows: list[dict[str, Any]]) -> None:
        about = {r["id"]: str(r["target"] or "") for r in rows if str(r["action"]).startswith(ABOUT_ACCOUNTS)}
        people = self._names.of([*(r["actor"]["id"] for r in rows if r["actor"]["kind"] == "user"), *about.values()])
        for row in rows:
            row["actor"].update(people.get(row["actor"]["id"]) or {})
            person = people.get(about.get(row["id"], ""))
            if person and person["email"]:
                row["targetUser"] = person


def _admin_row(entry: AuditEntry) -> dict[str, Any]:
    return {"id": f"admin:{entry.id}", "source": "admin", "at": entry.created_at, "action": entry.action,
            "target": entry.target, "outcome": entry.outcome.value,
            "actor": {"kind": "admin", "id": entry.admin_email, "name": entry.role, "email": entry.admin_email},
            "details": {**entry.metadata, **({"correlationId": entry.correlation_id} if entry.correlation_id else {})}}


def _auth_row(event: Mapping[str, Any]) -> dict[str, Any]:
    user_id = str(event.get("userId") or "")
    return {"id": f"auth:{event.get('id')}", "source": "auth", "at": parse_moment(event.get("createdAt")),
            "action": f"{AUTH_GROUP}{event.get('kind')}", "target": user_id,
            "outcome": (Outcome.SUCCESS if event.get("success") else Outcome.FAILED).value,
            "actor": {"kind": "user", "id": user_id, "name": "", "email": ""},
            "details": {k: event.get(k) for k in ("reason", "ip", "userAgent") if event.get(k)}}


def _platform_row(event: Mapping[str, Any]) -> dict[str, Any]:
    actor = str(event.get("actorId") or "")
    return {"id": f"platform:{event['id']}", "source": "platform", "at": parse_moment(event["at"]),
            "action": event["action"], "target": event["target"], "outcome": Outcome.SUCCESS.value,
            "actor": {"kind": "user" if actor else "system", "id": actor, "name": "", "email": ""},
            "details": dict(event["details"])}
