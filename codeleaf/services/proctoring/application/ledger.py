"""Reading and maintaining ledgers. :class:`ProctoringLedgerService` implements
:class:`codeleaf.contracts.proctoring.ProctoringLedger`."""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.errors import Forbidden, NotFound
from codeleaf.common.pagination import clamp_limit, decode_cursor, trim_overfetch
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ExamPurged, ParticipantReinstated
from codeleaf.contracts.exam import ExamDirectory
from codeleaf.contracts.proctoring import ViolationCounts
from codeleaf.services.proctoring.application.ports import LedgerRecords
from codeleaf.services.proctoring.domain.model import Ledger, ViolationType

MAX_PAGE = 1000


@dataclass(frozen=True)
class LedgerPage:
    items: list[Ledger]
    next_cursor: str | None


class ProctoringLedgerService:
    def __init__(self, exams: ExamDirectory, store: LedgerRecords) -> None:
        self._exams = exams
        self._store = store

    # ProctoringLedger ------------------------------------------------------
    def counts(self, room_id: str, student_ids: list[str]) -> dict[str, ViolationCounts]:
        """Counts for every requested student; students never flagged get zeros."""
        ledgers = self._store.many(room_id, list(dict.fromkeys(student_ids)))
        return {sid: _counts(ledgers.get(sid) or Ledger.empty(sid)) for sid in student_ids}

    # Mentor view -------------------------------------------------------------
    def list_for_mentor(self, principal: Principal, room_id: str, *, cursor: str | None,
                        limit: int | None) -> LedgerPage:
        if self._exams.summary(room_id) is None:
            raise NotFound("Exam not found")
        if not self._exams.is_mentor(room_id, principal.user_id):
            raise Forbidden("Only the exam's mentor can see proctoring counts")
        size = clamp_limit(limit, default=MAX_PAGE, maximum=MAX_PAGE)
        after = (decode_cursor(cursor) or {}).get("sid")
        rows = self._store.page(room_id, after=str(after) if after else None, limit=size + 1)
        items, next_cursor = trim_overfetch(rows, size, lambda ledger: {"sid": ledger.student_id})
        return LedgerPage(items=items, next_cursor=next_cursor)

    # Reactions to exam events (idempotent) ------------------------------------
    def on_exam_purged(self, event: ExamPurged) -> None:
        self._store.delete_room(event.room_id)

    def on_participant_reinstated(self, event: ParticipantReinstated) -> None:
        self._store.reset(event.room_id, event.student_id)


def _counts(ledger: Ledger) -> ViolationCounts:
    return ViolationCounts(fullscreen_exits=ledger.count(ViolationType.FULLSCREEN_EXIT),
                           copy_paste_attempts=ledger.count(ViolationType.COPY_PASTE),
                           last_flagged_at=ledger.last_flagged_at,
                           last_fullscreen_exit_at=ledger.last(ViolationType.FULLSCREEN_EXIT),
                           last_copy_paste_at=ledger.last(ViolationType.COPY_PASTE),
                           strict=ledger.strict_counts())
