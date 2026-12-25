"""The one-line summary of an exam, as a contract DTO and as JSON (shared by every list)."""

from __future__ import annotations

from typing import Any

from codeleaf.common.clock import iso
from codeleaf.contracts.exam import ExamSummary
from codeleaf.services.exam.domain.exam import Exam


def summary_of(exam: Exam) -> ExamSummary:
    return ExamSummary(
        room_id=exam.room_id, title=exam.title, mentor_id=exam.mentor_id, status=exam.status.value,
        timed=exam.settings.timed, duration_minutes=exam.settings.duration_minutes, created_at=exam.created_at,
        scheduled_start_at=exam.schedule.start_at if exam.schedule else None, started_at=exam.started_at,
        ended_at=exam.ended_at, participant_count=exam.member_count, question_count=len(exam.paper.questions),
        total_marks=exam.paper.max_score,
        question_types=tuple(dict.fromkeys(q.type.value for q in exam.paper.questions)),
        languages=tuple(lang.value for lang in exam.paper.languages))


def summary_dict(exam: Exam) -> dict[str, Any]:
    s = summary_of(exam)
    return {"roomId": s.room_id, "title": s.title, "mentorId": s.mentor_id, "status": s.status, "timed": s.timed,
            "durationMinutes": s.duration_minutes, "createdAt": iso(s.created_at),
            "scheduledStartAt": iso(s.scheduled_start_at), "startedAt": iso(s.started_at),
            "endedAt": iso(s.ended_at), "participantCount": s.participant_count, "questionCount": s.question_count,
            "totalMarks": s.total_marks, "questionTypes": list(s.question_types), "languages": list(s.languages),
            "locked": exam.closed_to_new_students, "endReason": exam.end_reason or None}
