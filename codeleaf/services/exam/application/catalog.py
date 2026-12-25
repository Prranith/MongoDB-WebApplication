"""The signed-in mentor's own exams ("Your exams"): a filtered, cursor-paged list."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from codeleaf.common.clock import Clock, iso
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.pagination import clamp_limit, trim_overfetch
from codeleaf.common.security import Principal
from codeleaf.services.exam.application.lifecycle import ExamLifecycle
from codeleaf.services.exam.application.paging import decode_position
from codeleaf.services.exam.application.ports import ExamCatalog
from codeleaf.services.exam.application.summaries import summary_dict
from codeleaf.services.exam.domain.errors import ExamNotFound
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus

MAX_PAGE = 100
#: Filter aliases accepted besides the plain statuses.
_ALIASES = {"active": (ExamStatus.WAITING.value, ExamStatus.LIVE.value)}


def parse_statuses(raw: str) -> tuple[str, ...]:
    """``"waiting,live"`` / ``"active"`` / ``""`` (all) -> the statuses to match."""
    known = {status.value for status in ExamStatus}
    picked: list[str] = []
    for part in (p.strip().lower() for p in (raw or "").split(",")):
        if not part:
            continue
        values = _ALIASES.get(part, (part,))
        if any(value not in known for value in values):
            raise ValidationFailed("status must be waiting, live, ended or active",
                                   details={"fields": {"status": "unknown status"}})
        picked.extend(v for v in values if v not in picked)
    return tuple(picked)


@dataclass(frozen=True)
class HostedPage:
    items: list[dict[str, Any]]
    next_cursor: str | None
    total: int


class HostedExams:
    """Pages through the exams the caller hosts."""

    def __init__(self, catalog: ExamCatalog, lifecycle: ExamLifecycle, clock: Clock) -> None:
        self._catalog = catalog
        self._lifecycle = lifecycle
        self._clock = clock

    def page(self, principal: Principal, *, status: str = "", limit: int = 20,
             cursor: str | None = None) -> HostedPage:
        statuses = parse_statuses(status)
        limit = clamp_limit(limit, default=20, maximum=MAX_PAGE)
        rows = self._catalog.hosted_page(principal.user_id, statuses=statuses, limit=limit + 1,
                                         before=decode_position(cursor, "createdAt", "roomId"))
        rows, next_cursor = trim_overfetch(rows, limit, lambda e: {"createdAt": iso(e.created_at), "roomId": e.room_id})
        items = [_item(exam) for exam in (self._fresh(exam) for exam in rows) if exam is not None]
        return HostedPage(items, next_cursor, self._catalog.count_hosted(principal.user_id, statuses=statuses))

    def _fresh(self, exam: Exam) -> Exam | None:
        """Apply a due auto-start or timer end, as every other read does (only when one is due)."""
        now = self._clock.now()
        if not (exam.auto_start_due(now) or exam.timer_expired(now)):
            return exam
        try:
            return self._lifecycle.current(exam.room_id)
        except ExamNotFound:
            return None


def _item(exam: Exam) -> dict[str, Any]:
    return {**summary_dict(exam), "scheduleConfirmed": bool(exam.schedule and exam.schedule.confirmed)}
