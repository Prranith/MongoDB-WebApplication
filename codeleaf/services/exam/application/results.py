"""Leaderboard, final results and the exam archive."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, replace
from typing import Any

from codeleaf.common.cache import TTLCache
from codeleaf.common.clock import Clock
from codeleaf.common.errors import Forbidden, ValidationFailed
from codeleaf.common.ids import constant_time_equals, hmac_hex
from codeleaf.common.pagination import clamp_limit, decode_cursor, trim_overfetch
from codeleaf.common.security import Principal
from codeleaf.contracts.assessment import QuestionType
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.ports import (
    AnswerKeyRepository,
    DatasetRepository,
    RoomRoster,
    SubmissionRepository,
    ViolationCounter,
)
from codeleaf.services.exam.application.projections import (
    ExamViews,
    ParticipantProjector,
    QuestionProjector,
    answer_key_view,
    leaderboard_row,
    submission_view,
)
from codeleaf.services.exam.application.queries import MediaResolver
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.domain.ranking import RankedParticipant, RankingPolicy
from codeleaf.services.exam.domain.submission import ScorePolicy, SubmissionRecord

MAX_PAGE = 1000
SORTS = ("score", "roll")


@dataclass(frozen=True)
class LeaderboardQuery:
    limit: int = 100
    offset: int = 0
    cursor: str | None = None
    sort: str = "score"
    q: str = ""


class Standings:
    """The ranked list of one room, built once per room per ``ttl`` and shared by all pages and pollers."""

    def __init__(self, roster: RoomRoster, submissions: SubmissionRepository, clock: Clock, *,
                 ttl_seconds: float) -> None:
        self._roster = roster
        self._submissions = submissions
        self._cache: TTLCache[list[RankedParticipant]] = TTLCache(ttl_seconds, max_entries=256, clock=clock)

    def ranked(self, room_id: str) -> list[RankedParticipant]:
        return self._cache.get_or_load(room_id, lambda: RankingPolicy.rank(self._roster.all(room_id)))

    def without_choices(self, room_id: str) -> list[RankedParticipant]:
        """What a student may see before the end: a finished student's total would tell which choices are right."""
        return self._cache.get_or_load(f"{room_id}|student", lambda: self._rank_without_choices(room_id))

    def _rank_without_choices(self, room_id: str) -> list[RankedParticipant]:
        work: dict[str, list[SubmissionRecord]] = defaultdict(list)
        for record in self._submissions.outcomes(room_id):
            if record.question_type != QuestionType.MCQ.value:
                work[record.student_id].append(record)
        return RankingPolicy.rank([replace(p, standing=ScorePolicy.standing(work[p.student_id]))
                                   for p in self._roster.all(room_id)])

    def fresh(self, room_id: str) -> list[RankedParticipant]:
        self._cache.invalidate(room_id)
        return self.ranked(room_id)


class Leaderboard:
    """Pages, filters and sorts the ranked list for the mentor and the participants."""

    def __init__(self, access: ExamAccess, standings: Standings, violations: ViolationCounter) -> None:
        self._access = access
        self._standings = standings
        self._violations = violations

    def page(self, room_id: str, principal: Principal, query: LeaderboardQuery) -> dict[str, Any]:
        viewer = self._access.as_mentor_or_participant(room_id, principal)
        exam = viewer.exam
        if query.sort not in SORTS:
            raise ValidationFailed("sort must be 'score' or 'roll'")
        complete = viewer.is_mentor or exam.status is ExamStatus.ENDED
        rows = self._standings.ranked(exam.room_id) if complete else self._standings.without_choices(exam.room_id)
        needle = query.q.strip().lower()
        if needle:
            rows = [r for r in rows if r.participant.matches(needle)]
        if query.sort == "roll":
            rows = sorted(rows, key=lambda r: RankingPolicy.roll_key(r.participant))
        total = len(rows)
        offset = max(0, query.offset)
        rows = rows[offset:]
        position = decode_cursor(query.cursor)
        if position:
            after = str(position.get("studentId", ""))
            index = next((i for i, r in enumerate(rows) if r.participant.student_id == after), None)
            if index is None:
                raise ValidationFailed("Invalid leaderboard cursor")
            rows = rows[index + 1:]
        limit = clamp_limit(query.limit, default=100, maximum=MAX_PAGE)
        page, next_cursor = trim_overfetch(rows[:limit + 1], limit, lambda r: {"studentId": r.participant.student_id})
        ids = [r.participant.student_id for r in page]
        violations = self._violations.counts_for(exam.room_id, ids) if viewer.is_mentor else {}
        return {
            "items": [leaderboard_row(r, violations.get(r.participant.student_id) if viewer.is_mentor else None)
                      for r in page],
            "total": total, "offset": offset, "hasMore": next_cursor is not None, "nextCursor": next_cursor,
            "maxScore": exam.paper.max_score, "questionCount": len(exam.paper.questions),
        }


class ArchiveLinks:
    """Signed, expiring archive download links (the notification service mails them)."""

    def __init__(self, secret_key: str, clock: Clock) -> None:
        self._secret = secret_key
        self._clock = clock

    def signature(self, room_id: str, expires: int) -> str:
        return hmac_hex(self._secret, f"exam-archive:{room_id}:{expires}")

    def verify(self, room_id: str, expires: str | None, signature: str | None) -> None:
        try:
            exp = int(expires or "")
        except ValueError:
            exp = 0
        valid = exp > self._clock.timestamp() and bool(signature) and \
            constant_time_equals(self.signature(room_id, exp), str(signature))
        if not valid:
            raise Forbidden("This download link is invalid or has expired.", code="LINK_INVALID")


@dataclass(frozen=True)
class ArchiveSources:
    """The read ports the archive collects a room from (Parameter Object)."""

    roster: RoomRoster
    submissions: SubmissionRepository
    datasets: DatasetRepository
    answer_keys: AnswerKeyRepository


class ExamArchive:
    """Everything an exam produced, in one document (mentor download or signed link)."""

    def __init__(self, sources: ArchiveSources, access: ExamAccess, standings: Standings, media: MediaResolver,
                 links: ArchiveLinks, clock: Clock) -> None:
        self._sources = sources
        self._access = access
        self._standings = standings
        self._media = media
        self._links = links
        self._clock = clock

    def for_mentor(self, room_id: str, principal: Principal) -> dict[str, Any]:
        return self.build(self._access.as_mentor(room_id, principal))

    def for_link(self, room_id: str, expires: str | None, signature: str | None) -> dict[str, Any]:
        self._links.verify(room_id, expires, signature)
        return self.build(self._access.exam(room_id))   # raises ExamNotFound for an unknown room

    def build(self, exam: Exam) -> dict[str, Any]:
        room = exam.room_id
        keys = self._sources.answer_keys.for_room(room)
        datasets = self._sources.datasets.many(room, [d.id for d in exam.datasets])
        participants = sorted(self._sources.roster.all(room), key=lambda p: (p.joined_at, p.student_id))
        submissions: dict[str, list[dict[str, Any]]] = {}
        for record in self._sources.submissions.for_room(room):
            submissions.setdefault(record.student_id, []).append(submission_view(record))
        return {
            "exam": {**ExamViews.common(exam, self._clock.now(), exam.member_count), "mentorId": exam.mentor_id},
            "questions": [QuestionProjector.mentor(q, self._media.for_exam(exam), keys) for q in exam.paper.questions],
            "datasets": [{"datasetId": d.meta.id, "name": d.meta.name, "collection": d.meta.collection,
                          "documents": list(d.documents)} for d in datasets],
            "answerKeys": [answer_key_view(k) for k in keys.values()],
            "participants": [ParticipantProjector.mentor(p) for p in participants],
            "removed": [ParticipantProjector.mentor(p) for p in participants if p.removed is not None],
            "leaderboard": [leaderboard_row(r) for r in self._standings.fresh(room)],
            "submissions": submissions,
        }
