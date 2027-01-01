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
    SubmissionRepository,
    ViolationCounter,
)
from codeleaf.services.exam.application.projections import (
    ParticipantProjector,
    QuestionProjector,
    dataset_view,
    settings_view,
    submission_view,
)
from codeleaf.services.exam.application.removal import ExamRemoval
from codeleaf.services.exam.application.summaries import summary_dict
from codeleaf.services.exam.domain.datasets import AnswerKey
from codeleaf.services.exam.domain.participant import Participant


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
                "mediaIds": list(dict.fromkeys(m for q in exam.paper.questions for m in q.media_ids)),
                "frozenAnswers": {qid: frozen_answer(key) for qid, key in keys.items()}}


def frozen_answer(key: AnswerKey) -> Any:
    """The stored expected result: rows with columns for SQL, the documents for Mongo."""
    if key.is_sql:
        return {"columns": list(key.columns), "rows": [list(row) for row in key.rows]}
    return list(key.documents)


class ExamAdminAdapter:
    """``contracts.exam.ExamAdmin``: operations for the admin console."""

    def __init__(self, exams: ExamReader, catalog: ExamCatalog, roster: RoomRoster, accounts: ParticipantAccounts,
                 lifecycle: ExamLifecycle, removal: ExamRemoval, papers: AdminPaperInspector,
                 violations: ViolationCounter | None = None, submissions: SubmissionRepository | None = None) -> None:
        self._exams = exams
        self._catalog = catalog
        self._roster = roster
        self._accounts = accounts
        self._lifecycle = lifecycle
        self._removal = removal
        self._papers = papers
        self._violations = violations
        self._submissions = submissions

    def list_exams(self, *, status: str = "", before: datetime | None = None, limit: int = 50) -> list[dict[str, Any]]:
        """Newest first, each with its proctoring switches and the room's answer and removal counts."""
        rows = []
        for exam in self._catalog.list(status=status, before=before, limit=max(1, min(limit, 200))):
            people = self._roster.all(exam.room_id)
            rows.append({**summary_dict(exam), "fullscreenRequired": exam.settings.fullscreen_required,
                         "blockCopyPaste": exam.settings.block_copy_paste,
                         "answered": sum(p.standing.answered for p in people),
                         "removed": sum(1 for p in people if p.removed is not None)})
        return rows

    def exam_detail(self, room_id: str, *, page: int = 1, limit: int = 100, query: str = "") -> dict[str, Any] | None:
        room = normalize(room_id)
        exam = self._exams.get(room)
        if exam is None:
            return None
        # Highest score first, as the console always listed them.
        everyone = sorted(self._roster.all(room), key=lambda p: (-p.visible_score, p.joined_at, p.student_id))
        counts = self._violations.counts_for(room, [p.student_id for p in everyone]) if self._violations else {}
        needle = query.strip().lower()
        people = [p for p in everyone if p.matches(needle)] if needle else everyone
        limit = max(1, min(limit, 500))
        start = (max(1, page) - 1) * limit
        shown = people[start:start + limit]
        answers = self._answers(room, {p.student_id for p in shown})
        participants = []
        for p in shown:
            view = ParticipantProjector.mentor(p, counts.get(p.student_id))
            view.update({"accountId": p.account_id, "submissions": answers.get(p.student_id, [])})
            participants.append(view)
        return {"exam": summary_dict(exam), "settings": settings_view(exam.settings),
                "participants": participants, "total": len(people), "page": max(1, page), "limit": limit,
                "totals": room_totals(everyone, counts)}

    def _answers(self, room_id: str, student_ids: set[str]) -> dict[str, list[dict[str, Any]]]:
        """Each shown student's latest answers (code, query or options, and the grade)."""
        if not student_ids or self._submissions is None:
            return {}
        found: dict[str, list[dict[str, Any]]] = {}
        for record in self._submissions.for_room(room_id):
            if record.student_id in student_ids:
                found.setdefault(record.student_id, []).append(submission_view(record))
        return found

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
                           "name": p.name, "answered": p.standing.answered, "correct": p.standing.correct,
                           "rollNo": p.roll_no, "joinedAt": iso(p.joined_at), "finished": p.finished,
                           "removed": p.removed is not None, "score": p.visible_score,
                           "status": exam.status.value if exam else "deleted"})
        return {"hosted": hosted, "joined": joined}

    def stats(self) -> dict[str, int]:
        counts = self._catalog.count_by_status()
        return {"exams": sum(counts.values()), **counts, "participants": self._accounts.count_all()}

    def exam_paper(self, room_id: str) -> dict[str, Any] | None:
        return self._papers.paper(room_id)


def room_totals(everyone: list[Participant], counts: dict[str, Any]) -> dict[str, Any]:
    """Whole-room figures for the console: answers, finished, removed and proctoring flags."""
    def exits(p: Participant) -> int:
        found = counts.get(p.student_id)
        return int(found.fullscreen_exits) if found else 0

    def pastes(p: Participant) -> int:
        found = counts.get(p.student_id)
        return int(found.copy_paste_attempts) if found else 0

    return {
        "participants": len(everyone),
        "answered": sum(p.standing.answered for p in everyone),
        "finished": sum(1 for p in everyone if p.finished),
        "removed": sum(1 for p in everyone if p.removed is not None),
        "flagged": sum(1 for p in everyone if p.student_id in counts and counts[p.student_id].total > 0),
        "fullscreenExits": sum(exits(p) for p in everyone),
        "copyPasteAttempts": sum(pastes(p) for p in everyone),
        "averageScore": round(sum(p.visible_score for p in everyone) / len(everyone), 2) if everyone else None,
    }
