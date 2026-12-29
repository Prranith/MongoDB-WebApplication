"""Spreadsheet exports: the same rows as the lists, all pages up to a bound."""

from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.contracts.identity import UserFilter
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.events import EventStream
from codeleaf.services.admin.application.requests import RequestExplorer
from codeleaf.services.admin.application.rooms import ExamAdministration
from codeleaf.services.admin.domain.csv_text import to_csv
from codeleaf.services.admin.domain.model import AdminActor
from codeleaf.services.admin.domain.stream import EventQuestion, Position

USERS = (("id", "User ID"), ("name", "Name"), ("email", "Email"), ("college", "College"), ("status", "Status"),
         ("emailVerified", "Email verified"), ("createdAt", "Created"))
EXAMS = (("roomId", "Room ID"), ("title", "Title"), ("status", "Status"), ("mentorId", "Mentor ID"),
         ("createdAt", "Created"), ("scheduledStartAt", "Scheduled start"), ("startedAt", "Started"),
         ("endedAt", "Ended"), ("endReason", "End reason"), ("timed", "Timed"),
         ("durationMinutes", "Duration (minutes)"), ("participantCount", "Participants"),
         ("questionCount", "Questions"), ("totalMarks", "Total marks"))
RESULTS = (("rank", "Rank"), ("name", "Name"), ("rollNo", "Roll number"), ("branch", "Branch"),
           ("section", "Section"), ("score", "Score"), ("answered", "Answered"), ("correct", "Correct"),
           ("finished", "Submitted"), ("removed", "Removed"), ("removedReason", "Removal reason"),
           ("fullscreenExits", "Fullscreen exits"), ("copyPasteAttempts", "Copy-paste attempts"),
           ("joinedAt", "Joined"), ("lastSubmissionAt", "Last submission"))
EVENTS = (("at", "Time"), ("source", "Source"), ("actorName", "Actor"), ("actorEmail", "Actor email"),
          ("actorId", "Actor ID"), ("action", "Action"), ("target", "Target"), ("outcome", "Outcome"),
          ("details", "Details"))
REQUESTS = (("at", "Time"), ("method", "Method"), ("path", "Path"), ("route", "Route"), ("status", "Status"),
            ("ms", "Duration (ms)"), ("subject", "Caller"), ("error", "Error"), ("instance", "Instance"),
            ("cid", "Correlation ID"))


@dataclass(frozen=True)
class Export:
    filename: str
    text: str
    rows: int
    truncated: bool


class Exporter:
    """Bounds keep one export within a request's time and memory; ``truncated`` says when one was hit."""

    MAX_USERS = 5000
    MAX_EXAMS = 2000
    MAX_EVENTS = 5000
    MAX_REQUESTS = 10_000

    def __init__(self, collaborators: Collaborators, exams: ExamAdministration, events: EventStream,
                 requests: RequestExplorer, auditor: Auditor, clock: Clock) -> None:
        self._c = collaborators
        self._exams = exams
        self._events = events
        self._requests = requests
        self._auditor = auditor
        self._clock = clock

    def users(self, actor: AdminActor, *, query: str, status: str, filters: UserFilter, sort: str) -> Export:
        identity = self._c.identity.require()

        def rows() -> Iterator[dict[str, Any]]:
            cursor = None
            while True:
                page = identity.list_users(query=query, status=status, cursor=cursor, limit=200, filters=filters,
                                           sort=sort)
                for u in page.items:
                    yield {"id": u.id, "name": u.name, "email": u.email, "college": u.college, "status": u.status,
                           "emailVerified": u.email_verified, "createdAt": u.created_at}
                cursor = page.next_cursor
                if not cursor:
                    return

        return self._export(actor, "users", USERS, rows(), self.MAX_USERS,
                            {"q": query, "status": status, "sort": sort})

    def exams(self, actor: AdminActor, *, status: str) -> Export:
        def rows() -> Iterator[dict[str, Any]]:
            before: datetime | None = None
            while True:
                page = self._exams.list(status=status, before=before, limit=200)
                yield from page.items
                before = page.next_before
                if before is None:
                    return

        return self._export(actor, "exams", EXAMS, rows(), self.MAX_EXAMS, {"status": status})

    def exam_results(self, actor: AdminActor, room_id: str) -> Export:
        results = self._c.exam_desk.require().results(room_id)
        room = str(results["exam"]["roomId"])
        rows = ({**row, **(row.get("violations") or {})} for row in results["items"])
        return self._export(actor, f"exam-{room}-results", RESULTS, rows, len(results["items"]), {}, target=room)

    def events(self, actor: AdminActor, question: EventQuestion) -> Export:
        def rows() -> Iterator[dict[str, Any]]:
            position: Position | None = Position()
            while position is not None:
                page = self._events.page(question, position=position, limit=500)
                for e in page.items:
                    who = e["actor"]
                    yield {**e, "actorName": who["name"], "actorEmail": who["email"], "actorId": who["id"],
                           "details": json.dumps(e["details"], default=str, ensure_ascii=False)}
                position = page.next

        return self._export(actor, "events", EVENTS, rows(), self.MAX_EVENTS,
                            {k: v for k, v in vars(question).items() if v})

    def requests(self, actor: AdminActor, *, subject: str, path: str, min_status: int | None) -> Export:
        prefix = path if path.startswith("/") else ""   # the log finds a beginning; anything else is matched here

        def rows() -> Iterator[dict[str, Any]]:
            before, before_id = None, None
            while True:
                page = self._requests.recent(limit=1000, before=before, before_id=before_id, subject=subject,
                                             path=prefix, min_status=min_status)
                yield from (row for row in page.items if path in str(row.get("path") or ""))
                before, before_id = page.next_before, page.next_id
                if before is None:
                    return

        return self._export(actor, "requests", REQUESTS, rows(), self.MAX_REQUESTS,
                            {"subject": subject, "path": path, "minStatus": min_status})

    def _export(self, actor: AdminActor, kind: str, columns: tuple[tuple[str, str], ...],
                rows: Iterator[Mapping[str, Any]], bound: int, filters: Mapping[str, Any], *,
                target: str = "") -> Export:
        """Exports hand out personal data, so each is in the audit trail with its filters and size."""
        def write() -> Export:
            kept = [row for _, row in zip(range(bound), rows, strict=False)]
            truncated = next(rows, None) is not None
            stamp = self._clock.now().strftime("%Y%m%d-%H%M")
            return Export(f"codeleaf-{kind}-{stamp}.csv", to_csv(columns, kept), len(kept), truncated)

        return self._auditor.perform(actor, f"export.{kind if not target else 'exam_results'}", target or kind, write,
                                     metadata={"filters": {k: v for k, v in filters.items() if v}},
                                     describe=lambda e: {"rows": e.rows, "truncated": e.truncated})
