"""``contracts.exam.ExamOperations``: an administrator running somebody else's exam.

Every change goes through the use case the mentor uses, on the mentor's
behalf, so the exam's own rules (what may change once it runs, seat limits,
the booked end, the announced events) hold for administrators too.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any

from codeleaf.common.clock import iso
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.security import Principal
from codeleaf.contracts.exam import PARTICIPANT_SORTS, PARTICIPANT_STATES
from codeleaf.contracts.room_ids import normalize
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.admin import room_totals
from codeleaf.services.exam.application.authoring import ExamAuthoring, ScheduleRequest
from codeleaf.services.exam.application.lifecycle import ExamLifecycle
from codeleaf.services.exam.application.moderation import Moderation
from codeleaf.services.exam.application.ports import RoomRoster, SubmissionRepository, ViolationCounter
from codeleaf.services.exam.application.projections import (
    ParticipantProjector,
    leaderboard_row,
    settings_view,
    submission_view,
)
from codeleaf.services.exam.application.results import Standings
from codeleaf.services.exam.application.summaries import summary_dict
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.participant import Participant

MAX_PAGE = 500
MAX_REASON = 200


class ExamOperatorDesk:
    def __init__(self, access: ExamAccess, lifecycle: ExamLifecycle, authoring: ExamAuthoring,
                 moderation: Moderation, roster: RoomRoster, submissions: SubmissionRepository, standings: Standings,
                 violations: ViolationCounter) -> None:
        self._access = access
        self._lifecycle = lifecycle
        self._authoring = authoring
        self._moderation = moderation
        self._roster = roster
        self._submissions = submissions
        self._standings = standings
        self._violations = violations

    # The exam -------------------------------------------------------------------
    def exam(self, room_id: str) -> dict[str, Any]:
        return exam_view(self._access.exam(normalize(room_id)))

    def rename(self, room_id: str, title: str) -> dict[str, Any]:
        room, mentor = self._for_mentor(room_id)
        return exam_view(self._authoring.rename(room, mentor, title))

    def update_settings(self, room_id: str, changes: Mapping[str, Any]) -> dict[str, Any]:
        room, mentor = self._for_mentor(room_id)
        return exam_view(self._authoring.update_settings(room, mentor, changes))

    def set_schedule(self, room_id: str, *, start_at: datetime | None, confirmed: bool,
                     tz_offset_minutes: int = 0, tz_label: str = "UTC") -> dict[str, Any]:
        room, mentor = self._for_mentor(room_id)
        return exam_view(self._authoring.set_schedule(
            room, mentor, ScheduleRequest(start_at, confirmed, tz_offset_minutes, tz_label)))

    def start(self, room_id: str) -> dict[str, Any]:
        exam = self._access.exam(normalize(room_id))
        # The mentor's e-mails keep the time zone they scheduled in, when they did.
        zone = ({"tz_offset_minutes": exam.schedule.tz_offset_minutes, "tz_label": exam.schedule.tz_label}
                if exam.schedule else {})
        result = self._lifecycle.start(exam.room_id, _acting_as_mentor(exam), override_schedule=True, **zone)
        return {**exam_view(result.exam), "alreadyLive": result.already_live}

    def extend(self, room_id: str, minutes: int) -> dict[str, Any]:
        room, mentor = self._for_mentor(room_id)
        return exam_view(self._authoring.extend(room, mentor, minutes))

    def set_locked(self, room_id: str, locked: bool) -> dict[str, Any]:
        room, mentor = self._for_mentor(room_id)
        return exam_view(self._lifecycle.set_locked(room, mentor, locked))

    # The people --------------------------------------------------------------------
    def participants(self, room_id: str, *, state: str = "", query: str = "", sort: str = "score", page: int = 1,
                     limit: int = 100) -> dict[str, Any]:
        if state and state not in PARTICIPANT_STATES:
            raise ValidationFailed(f"state must be one of {', '.join(PARTICIPANT_STATES)}", details={"field": "state"})
        if sort not in PARTICIPANT_SORTS:
            raise ValidationFailed(f"sort must be one of {', '.join(PARTICIPANT_SORTS)}", details={"field": "sort"})
        room = self._access.exam(normalize(room_id)).room_id
        everyone = self._roster.all(room)   # bounded by the room's capacity
        counts = self._violations.counts_for(room, [p.student_id for p in everyone])
        needle = query.strip().lower()

        def flagged(p: Participant) -> bool:
            found = counts.get(p.student_id)
            return found is not None and found.fullscreen_exits + found.copy_paste_attempts > 0

        fits = {"": lambda p: True, "active": lambda p: not p.finished and p.removed is None,
                "finished": lambda p: p.finished and p.removed is None, "removed": lambda p: p.removed is not None,
                "flagged": flagged}[state]
        found = sorted((p for p in everyone if fits(p) and (not needle or p.matches(needle))), key=_ORDERS[sort])
        limit, page = max(1, min(limit, MAX_PAGE)), max(1, page)
        shown = found[(page - 1) * limit:page * limit]
        return {"items": [_person(p, counts) for p in shown], "total": len(found), "page": page, "limit": limit,
                "totals": room_totals(everyone, counts)}

    def submissions(self, room_id: str, student_id: str) -> dict[str, Any]:
        exam = self._access.exam(normalize(room_id))
        participant = self._access.student(exam, student_id)
        counts = self._violations.counts_for(exam.room_id, [student_id])
        titles = {q.id: q.title or q.text[:120] for q in exam.paper.questions}
        return {"participant": _person(participant, counts),
                "items": [{**submission_view(record), "questionTitle": titles.get(record.question_id, "")}
                          for record in self._submissions.for_student(exam.room_id, student_id)]}

    def results(self, room_id: str) -> dict[str, Any]:
        exam = self._access.exam(normalize(room_id))
        rows = self._standings.ranked(exam.room_id)
        counts = self._violations.counts_for(exam.room_id, [r.participant.student_id for r in rows])
        return {"exam": exam_view(exam), "maxScore": exam.paper.max_score, "questionCount": len(exam.paper.questions),
                "items": [leaderboard_row(r, counts.get(r.participant.student_id)) for r in rows]}

    def remove_participant(self, room_id: str, student_id: str, *, reason: str, keep_score: bool) -> dict[str, Any]:
        reason = " ".join((reason or "").split())
        if len(reason) > MAX_REASON:
            raise ValidationFailed(f"reason must be at most {MAX_REASON} characters", details={"field": "reason"})
        return ParticipantProjector.mentor(self._moderation.expel(
            normalize(room_id), student_id, reason=reason, keep_score=keep_score))

    def reinstate_participant(self, room_id: str, student_id: str) -> dict[str, Any]:
        room, mentor = self._for_mentor(room_id)
        return ParticipantProjector.mentor(self._moderation.reinstate(room, mentor, student_id))

    def submit_for(self, room_id: str, student_id: str) -> dict[str, Any]:
        return ParticipantProjector.mentor(self._moderation.submit_for(normalize(room_id), student_id))

    def _for_mentor(self, room_id: str) -> tuple[str, Principal]:
        exam = self._access.exam(normalize(room_id))
        return exam.room_id, _acting_as_mentor(exam)


def _acting_as_mentor(exam: Exam) -> Principal:
    return Principal(user_id=exam.mentor_id, name="", email="")


def _person(p: Participant, counts: Mapping[str, Any]) -> dict[str, Any]:
    return {**ParticipantProjector.mentor(p, counts.get(p.student_id)), "accountId": p.account_id}


_ORDERS = {
    "score": lambda p: (-p.visible_score, p.joined_at, p.student_id),
    "name": lambda p: (p.name.lower(), p.student_id),
    "roll": lambda p: (p.roll_no, p.student_id),
    "joined": lambda p: (p.joined_at, p.student_id),
}


def exam_view(exam: Exam) -> dict[str, Any]:
    schedule = exam.schedule
    # ``locked`` in the summary is also true for an ended exam; this is the switch itself.
    return {**summary_dict(exam), "lockedByMentor": exam.locked, "settings": settings_view(exam.settings),
            "schedule": {"startAt": iso(schedule.start_at), "confirmed": schedule.confirmed,
                         "tzOffsetMinutes": schedule.tz_offset_minutes, "tzLabel": schedule.tz_label}
            if schedule else None}
