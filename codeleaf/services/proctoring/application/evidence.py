"""Screenshots that explain a strict violation.

They are ordinary media items in the scope ``("proctoring", "<room>:<student>")``:
the student's browser uploads them after its report, only the exam's mentor can
see them, and the student can neither view nor delete them.
"""

from __future__ import annotations

from collections.abc import Callable

from codeleaf.common.errors import Forbidden, NotFound
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ExamPurged
from codeleaf.contracts.exam import ExamDirectory
from codeleaf.contracts.media import MediaLibrary, MediaRef
from codeleaf.contracts.room_ids import normalize
from codeleaf.services.proctoring.application.ports import LedgerRecords, ViolationTally

EVIDENCE_SCOPE = "proctoring"
MAX_IMAGES = 10          # per student and exam
_PAGE = 500


def evidence_scope(room_id: str, student_id: str) -> str:
    return f"{normalize(room_id)}:{student_id}"


class EvidencePolicy:
    """``contracts.media.MediaAccessPolicy`` for scope kind ``proctoring``."""

    def __init__(self, exams: ExamDirectory, ledgers: ViolationTally,
                 library: Callable[[], MediaLibrary | None]) -> None:
        self._exams = exams
        self._ledgers = ledgers
        self._library = library

    def can_upload(self, principal: Principal, scope_id: str) -> bool:
        """The student's own account, once a strict violation is recorded, a few images at most.
        The report has usually removed the student already, so that does not matter here."""
        room_id, _, student_id = scope_id.partition(":")
        if scope_id != evidence_scope(room_id, student_id):
            return False
        participant = self._exams.participant(room_id, student_id) if student_id else None
        if participant is None or participant.account_id != principal.user_id:
            return False
        ledger = self._ledgers.get(room_id, student_id)
        library = self._library()
        return (ledger is not None and bool(ledger.strict_counts()) and library is not None
                and len(library.list_scope(EVIDENCE_SCOPE, scope_id)) < MAX_IMAGES)

    def can_view(self, principal: Principal, scope_id: str) -> bool:
        return self._exams.is_mentor(scope_id.partition(":")[0], principal.user_id)

    def can_delete(self, principal: Principal, scope_id: str) -> bool:
        return False


class EvidenceService:
    def __init__(self, exams: ExamDirectory, ledgers: LedgerRecords,
                 library: Callable[[], MediaLibrary | None]) -> None:
        self._exams = exams
        self._ledgers = ledgers
        self._library = library

    def list_for_mentor(self, principal: Principal, room_id: str, student_id: str) -> list[MediaRef]:
        if self._exams.summary(room_id) is None:
            raise NotFound("Exam not found")
        if not self._exams.is_mentor(room_id, principal.user_id):
            raise Forbidden("Only the exam's mentor can see proctoring evidence")
        library = self._library()
        return library.list_scope(EVIDENCE_SCOPE, evidence_scope(room_id, student_id)) if library else []

    def on_exam_purged(self, event: ExamPurged) -> None:
        """Deletes the images; runs before the room's ledgers go, which name the students."""
        library = self._library()
        after: str | None = None
        while library is not None:
            page = self._ledgers.page(event.room_id, after=after, limit=_PAGE)
            for ledger in page:
                if ledger.strict_counts():
                    library.delete_scope(EVIDENCE_SCOPE, evidence_scope(event.room_id, ledger.student_id))
            if len(page) < _PAGE:
                return
            after = page[-1].student_id
