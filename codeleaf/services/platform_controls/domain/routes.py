"""Which v1 request belongs to which switch, and what maintenance mode leaves open.

Only the versioned API is listed: the classic API reaches every service
through it, so one table covers both.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass

from codeleaf.contracts.execution import Language
from codeleaf.services.platform_controls.domain import catalogue


@dataclass(frozen=True)
class RouteRule:
    """A request to ``method path`` uses ``feature``; ``room`` is the captured room number, if any."""

    feature: str
    method: str
    path: str

    def match(self, method: str, path: str) -> re.Match[str] | None:
        return re.fullmatch(self.path, path) if method == self.method else None


_ROOM = r"(?P<room>[^/]+)"
CREATE_EXAM = RouteRule(catalogue.EXAM_CREATE, "POST", r"/api/v1/exams")
JOIN_EXAM = RouteRule(catalogue.EXAM_JOIN, "POST", rf"/api/v1/exams/{_ROOM}/participants")
JOIN_MEETING = RouteRule(catalogue.MEETING_JOIN, "POST", rf"/api/v1/meetings/{_ROOM}/participants")

RULES: tuple[RouteRule, ...] = (
    RouteRule(catalogue.SIGNUP, "POST", r"/api/v1/auth/signup(?:/resend)?"),
    RouteRule(catalogue.SIGNIN, "POST", r"/api/v1/auth/sessions"),
    RouteRule(catalogue.CODE_RUNS, "POST", r"/api/v1/executions(?:/.*)?"),
    RouteRule(catalogue.SQL, "POST", r"/api/v1/sql/.*"),
    RouteRule(catalogue.MONGO, "POST", r"/api/v1/mongo/.*"),
    RouteRule(catalogue.ASSISTANT, "POST", r"/api/v1/assistant/.*"),
    CREATE_EXAM,
    JOIN_EXAM,
    RouteRule(catalogue.MEETING_CREATE, "POST", r"/api/v1/meetings(?:/reservations)?"),
    JOIN_MEETING,
)

#: Switches that let the people already inside a room come back.
SEAT_FEATURES = frozenset({catalogue.EXAM_JOIN, catalogue.MEETING_JOIN})


def rule_for(method: str, path: str) -> tuple[RouteRule, str] | None:
    """The rule a request falls under, with its room number ("" when the path has none)."""
    for rule in RULES:
        match = rule.match(method, path)
        if match is not None:
            return rule, match.groupdict().get("room") or ""
    return None


def language_of(raw: object) -> str:
    """The per-language switch of a run request's ``language`` ("" when it is not one we know)."""
    try:
        return catalogue.language_feature(Language.parse(str(raw or "")))
    except ValueError:
        return ""


# Maintenance ----------------------------------------------------------------------------
Predicate = Callable[[str, str], bool]
_GATED = re.compile(r"/api/v1(?:/.*)?")
#: The console, health checks, this service's status, callbacks that carry their own secret (exam timer, queue
#: drain), and reading or ending your own session (the page needs it to know who it is showing the message to).
_ALWAYS_OPEN = re.compile(r"/api/v1/(?:(?:admin|platform|webhooks)(?:/.*)?|health|jobs/drain)")
_SESSION = frozenset({("GET", "/api/v1/auth/session"), ("DELETE", "/api/v1/auth/sessions/current")})
#: What a person inside a running exam or meeting still calls. Signing in is part of it (their browser may have
#: crashed); starting an exam is new work, so it is not here.
_RUNNING = re.compile(r"/api/v1/(?:exams/[^/]+(?:/(?!start$).*)?|meetings/(?!reservations$)[^/]+(?:/.*)?"
                      r"|proctoring/.*|media(?:/.*)?|jobs/[^/]+|auth/sessions)")


def closed_by_maintenance(method: str, path: str, *, include_running: bool) -> bool:
    """Whether maintenance mode refuses this request (joins of new people are decided by the caller)."""
    if _GATED.fullmatch(path) is None or _ALWAYS_OPEN.fullmatch(path) or (method, path) in _SESSION:
        return False
    return include_running or _RUNNING.fullmatch(path) is None
