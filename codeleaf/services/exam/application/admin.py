"""``contracts.exam.ExamAdmin``: what the operations console may see and do.

:class:`ExamAdminAdapter` is a Facade over the use cases and read ports an
operator needs; the paper inspection it offers lives in
:class:`AdminPaperInspector` so each class has one reason to change.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from codeleaf.common.clock import iso
from codeleaf.common.errors import NotFound
from codeleaf.contracts.room_ids import normalize
from codeleaf.services.exam.application.lifecycle import ExamLifecycle
from codeleaf.services.exam.application.ports import (
    AnswerKeyRepository,
    DatasetRepository,
    ExamCatalog,
    ExamReader,
    ParticipantAccounts,
    RoomRoster,
)
from codeleaf.services.exam.application.projections import (
    ParticipantProjector,
    QuestionProjector,
    dataset_view,
    settings_view,
)
from codeleaf.services.exam.application.removal import ExamRemoval
from codeleaf.services.exam.application.summaries import summary_dict


class AdminPaperInspector:
    """The paper for the admin console: questions as the mentor sees them, datasets with a
    sample of documents, and the paper's change history. Media is listed by id only."""

    DATASET_SAMPLE = 20

    def __init__(self, exams: ExamReader, datasets: DatasetRepository, answer_keys: AnswerKeyRepository) -> None:
        self._exams = exams
        self._datasets = datasets
        self._answer_keys = answer_keys

    def paper(self, room_id: str) -> dict[str, Any] | None:
        room = normalize(room_id)
        exam = self._exams.get(room)
        if exam is None:
            return None
        keys = self._answer_keys.for_room(room)
        loaded = {d.meta.id: d for d in self._datasets.many(room, [m.id for m in exam.datasets])}
        datasets = [{**dataset_view(meta),
                     "sample": [dict(doc) for doc in loaded[meta.id].documents[:self.DATASET_SAMPLE]]
                     if meta.id in loaded else []} for meta in exam.datasets]
        return {"paperVersion": exam.paper.version,
                "questions": [QuestionProjector.mentor(q, {}, keys) for q in exam.paper.questions],
                "datasets": datasets,
                "paperAudit": [{"paperVersion": e.paper_version, "at": iso(e.at), "by": e.by,
                                "questionCount": e.question_count,
                                "changedQuestionIds": list(e.changed_question_ids),
                                "removedQuestionIds": list(e.removed_question_ids)}
                               for e in reversed(exam.paper.audit)],
                "mediaIds": list(dict.fromkeys(m for q in exam.paper.questions for m in q.media_ids))}


class ExamAdminAdapter:
    """``contracts.exam.ExamAdmin``: operations for the admin console."""

    def __init__(self, exams: ExamReader, catalog: ExamCatalog, roster: RoomRoster, accounts: ParticipantAccounts,
                 lifecycle: ExamLifecycle, removal: ExamRemoval, papers: AdminPaperInspector) -> None:
        self._exams = exams
        self._catalog = catalog
        self._roster = roster
        self._accounts = accounts
        self._lifecycle = lifecycle
        self._removal = removal
        self._papers = papers

    def list_exams(self, *, status: str = "", before: datetime | None = None, limit: int = 50) -> list[dict[str, Any]]:
        return [summary_dict(e) for e in self._catalog.list(status=status, before=before,
                                                            limit=max(1, min(limit, 200)))]

    def exam_detail(self, room_id: str, *, page: int = 1, limit: int = 100, query: str = "") -> dict[str, Any] | None:
        room = normalize(room_id)
        exam = self._exams.get(room)
        if exam is None:
            return None
        people = sorted(self._roster.all(room), key=lambda p: (p.joined_at, p.student_id))
        needle = query.strip().lower()
        if needle:
            people = [p for p in people if p.matches(needle)]
        limit = max(1, min(limit, 500))
        start = (max(1, page) - 1) * limit
        return {"exam": summary_dict(exam), "settings": settings_view(exam.settings),
                "participants": [ParticipantProjector.mentor(p) for p in people[start:start + limit]],
                "total": len(people), "page": max(1, page), "limit": limit}

    def force_end(self, room_id: str, *, actor: str) -> dict[str, Any]:
        result = self._lifecycle.force_end(normalize(room_id))
        return {**summary_dict(result.exam), "alreadyEnded": result.already_ended, "actor": actor}

    def purge(self, room_id: str, *, actor: str) -> None:
        room = normalize(room_id)
        if not self._exams.exists(room):
            raise NotFound("Exam not found")
        self._removal.purge(room)

    def exams_of_user(self, user_id: str) -> dict[str, list[dict[str, Any]]]:
        hosted = [summary_dict(e) for e in self._catalog.hosted_by(user_id)]
        joined = []
        for p in self._accounts.of_account(user_id):
            exam = self._exams.get(p.room_id)
            joined.append({"roomId": p.room_id, "title": exam.title if exam else "", "studentId": p.student_id,
                           "rollNo": p.roll_no, "joinedAt": iso(p.joined_at), "finished": p.finished,
                           "removed": p.removed is not None, "score": p.visible_score,
                           "status": exam.status.value if exam else "deleted"})
        return {"hosted": hosted, "joined": joined}

    def stats(self) -> dict[str, int]:
        counts = self._catalog.count_by_status()
        return {"exams": sum(counts.values()), **counts, "participants": self._accounts.count_all()}

    def exam_paper(self, room_id: str) -> dict[str, Any] | None:
        return self._papers.paper(room_id)
