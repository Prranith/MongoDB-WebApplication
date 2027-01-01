"""Role-specific views of exam data (camelCase JSON-ready dicts).

Paper privacy is decided here and only here: the student projection never
contains correct options, expected queries, answer keys, editorial code or
hidden test cases, and participants of other students are reduced to their
public profile.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any

from codeleaf.common.clock import iso
from codeleaf.contracts.media import MediaRef
from codeleaf.contracts.proctoring import ViolationCounts
from codeleaf.contracts.room_ids import display
from codeleaf.services.exam.domain.datasets import AnswerKey, DatasetMeta
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.domain.paper import Question
from codeleaf.services.exam.domain.participant import Participant
from codeleaf.services.exam.domain.ranking import RankedParticipant
from codeleaf.services.exam.domain.settings import ExamSettings
from codeleaf.services.exam.domain.submission import SubmissionRecord


def settings_view(settings: ExamSettings) -> dict[str, Any]:
    return {"timed": settings.timed, "durationMinutes": settings.duration_minutes,
            "fullscreenRequired": settings.fullscreen_required, "blockCopyPaste": settings.block_copy_paste,
            "maxFullscreenExits": settings.max_fullscreen_exits,
            "maxCopyPasteAttempts": settings.max_copy_paste_attempts,
            "revealHiddenFailures": settings.reveal_hidden_failures, "strictProctoring": settings.strict_proctoring}


def dataset_view(meta: DatasetMeta) -> dict[str, Any]:
    return {"datasetId": meta.id, "name": meta.name, "collection": meta.collection, "docCount": meta.doc_count,
            "createdAt": iso(meta.created_at)}


def answer_key_view(key: AnswerKey) -> dict[str, Any]:
    view = {"questionId": key.question_id, "kind": key.kind, "query": key.query, "datasetIds": list(key.dataset_ids),
            "count": key.count, "preview": key.preview, "frozenAt": iso(key.frozen_at)}
    if key.is_sql:
        view["columns"] = list(key.columns)
    return view


#: Rows of the expected result a student may see (the original product showed the first five).
EXPECTED_PREVIEW_ROWS = 5


def expected_preview_view(key: AnswerKey) -> dict[str, Any]:
    """What a student may see of an answer key: its size and first rows, never the query."""
    view = {"questionId": key.question_id, "count": key.count, "preview": list(key.preview)[:EXPECTED_PREVIEW_ROWS]}
    if key.is_sql:
        view["columns"] = list(key.columns)
    return view


def _media(question: Question, media: Mapping[str, MediaRef]) -> list[dict[str, Any]]:
    refs = []
    for media_id in question.media_ids:
        ref = media.get(media_id)
        refs.append({"id": media_id, "url": ref.url, "mimeType": ref.mime_type, "name": ref.name, "size": ref.size}
                    if ref else {"id": media_id, "url": None})
    return refs


class QuestionProjector:
    @staticmethod
    def mentor(question: Question, media: Mapping[str, MediaRef],
               answer_keys: Mapping[str, AnswerKey] | None = None) -> dict[str, Any]:
        view = QuestionProjector._base(question, media)
        if question.mcq:
            view["mcq"] = {"options": list(question.mcq.options), "correctOptions": list(question.mcq.correct),
                           "multiSelect": question.mcq.multi_select, "partialCredit": question.mcq.partial_credit}
        if question.coding:
            c = question.coding
            view["coding"] = {
                "allowedLanguages": [lang.value for lang in c.allowed_languages], "templateType": c.template_type.value,
                "templates": {lang.value: {"starterCode": t.starter_code, "driverCode": t.driver_code,
                                           "editorialCode": t.editorial_code} for lang, t in c.templates.items()},
                "testCases": [{"input": t.input, "expectedOutput": t.expected_output, "isSample": t.is_sample}
                              for t in c.test_cases]}
            view["coding"]["defaultLanguage"] = c.opening_language.value if c.opening_language else None
        if question.query:
            key = (answer_keys or {}).get(question.id)
            view["query"] = {"datasetIds": list(question.query.dataset_ids),
                             "expectedQuery": question.query.expected_query,
                             "orderSensitive": question.query.order_sensitive,
                             "answerKey": {"frozen": key is not None, "count": key.count if key else 0,
                                           "frozenAt": iso(key.frozen_at) if key else None}}
        return view

    @staticmethod
    def student(question: Question, media: Mapping[str, MediaRef]) -> dict[str, Any]:
        view = QuestionProjector._base(question, media)
        if question.mcq:
            view["mcq"] = {"options": list(question.mcq.options), "multiSelect": question.mcq.multi_select}
        if question.coding:
            c = question.coding
            view["coding"] = {
                "allowedLanguages": [lang.value for lang in c.allowed_languages], "templateType": c.template_type.value,
                "templates": {lang.value: {"starterCode": t.starter_code, "driverCode": t.driver_code}
                              for lang, t in c.templates.items()},
                "sampleCases": [{"input": t.input, "expectedOutput": t.expected_output} for t in c.samples]}
            view["coding"]["defaultLanguage"] = c.opening_language.value if c.opening_language else None
        if question.query:
            view["query"] = {"datasetIds": list(question.query.dataset_ids),
                             "orderSensitive": question.query.order_sensitive}
        return view

    @staticmethod
    def _base(question: Question, media: Mapping[str, MediaRef]) -> dict[str, Any]:
        return {"id": question.id, "type": question.type.value, "title": question.title, "text": question.text,
                "marks": question.marks, "media": _media(question, media)}


class ParticipantProjector:
    @staticmethod
    def public(p: Participant) -> dict[str, Any]:
        return {"studentId": p.student_id, "name": p.name, "rollNo": p.roll_no, "branch": p.branch,
                "section": p.section, "joinedAt": iso(p.joined_at)}

    @staticmethod
    def own(p: Participant) -> dict[str, Any]:
        return {**ParticipantProjector.public(p), "finished": p.finished, "finishedAt": iso(p.finished_at),
                "removed": {"reason": p.removed.reason, "by": p.removed.by, "at": iso(p.removed.at)}
                if p.removed else None}

    @staticmethod
    def mentor(p: Participant, violations: ViolationCounts | None = None) -> dict[str, Any]:
        view = {**ParticipantProjector.public(p), "finished": p.finished, "finishedAt": iso(p.finished_at),
                "removed": {"reason": p.removed.reason, "at": iso(p.removed.at), "keepScore": p.removed.keep_score,
                            "by": p.removed.by} if p.removed else None,
                "score": p.visible_score, "answered": p.standing.answered, "correct": p.standing.correct,
                "lastSubmissionAt": iso(p.standing.last_submission_at)}
        if violations is not None:
            view["violations"] = violation_view(violations)
        return view


def violation_view(counts: ViolationCounts) -> dict[str, Any]:
    return {"fullscreenExits": counts.fullscreen_exits, "copyPasteAttempts": counts.copy_paste_attempts,
            "lastFlaggedAt": iso(counts.last_flagged_at),
            "lastFullscreenExitAt": iso(counts.last_fullscreen_exit_at),
            "lastCopyPasteAt": iso(counts.last_copy_paste_at),
            **({"strict": dict(counts.strict)} if counts.strict else {})}


def leaderboard_row(row: RankedParticipant, violations: ViolationCounts | None = None) -> dict[str, Any]:
    p = row.participant
    view = {"rank": row.rank, "studentId": p.student_id, "name": p.name, "rollNo": p.roll_no, "branch": p.branch,
            "section": p.section, "score": row.score, "answered": p.standing.answered, "correct": p.standing.correct,
            "lastSubmissionAt": iso(p.standing.last_submission_at), "finished": p.finished,
            "removed": p.removed is not None, "removedReason": p.removed.reason if p.removed else "",
            "joinedAt": iso(p.joined_at)}
    if violations is not None:
        view["violations"] = violation_view(violations)
    return view


def submission_view(record: SubmissionRecord) -> dict[str, Any]:
    g = record.graded
    return {"questionId": record.question_id, "questionType": record.question_type,
            "answer": {"selectedOptions": list(record.answer.selected_options), "code": record.answer.code,
                       "language": record.answer.language, "query": record.answer.query},
            "graded": {"score": g.score, "maxScore": g.max_score, "verdict": g.verdict, "correct": g.correct,
                       "passed": g.passed, "total": g.total, "error": g.error, "runtimeMs": g.runtime_ms}
            if g else None,
            "submittedAt": iso(record.submitted_at), "draftSavedAt": iso(record.draft_saved_at)}


class ExamViews:
    """The exam as each role sees it."""

    @staticmethod
    def common(exam: Exam, now: datetime, participant_count: int) -> dict[str, Any]:
        schedule = exam.schedule
        return {
            "roomId": exam.room_id, "displayRoomId": display(exam.room_id), "title": exam.title,
            "status": exam.status.value, "locked": exam.closed_to_new_students,
            "settings": settings_view(exam.settings),
            "schedule": {"startAt": iso(schedule.start_at), "confirmed": schedule.confirmed,
                         "tzOffsetMinutes": schedule.tz_offset_minutes, "tzLabel": schedule.tz_label}
            if schedule else None,
            "createdAt": iso(exam.created_at), "startedAt": iso(exam.started_at), "endedAt": iso(exam.ended_at),
            "endReason": exam.end_reason or None, "remainingSeconds": exam.remaining_seconds(now),
            "paperVersion": exam.paper.version, "participantCount": participant_count,
            "questionCount": len(exam.paper.questions), "maxScore": exam.paper.max_score, "serverTime": iso(now),
        }

    @staticmethod
    def mentor(exam: Exam, now: datetime, participant_count: int, media: Mapping[str, MediaRef],
               answer_keys: Mapping[str, AnswerKey]) -> dict[str, Any]:
        return {**ExamViews.common(exam, now, participant_count), "role": "mentor", "mentorId": exam.mentor_id,
                "questions": [QuestionProjector.mentor(q, media, answer_keys) for q in exam.paper.questions],
                "datasets": [dataset_view(d) for d in exam.datasets],
                "paperAudit": [{"paperVersion": e.paper_version, "at": iso(e.at), "questionCount": e.question_count,
                                "changedQuestionIds": list(e.changed_question_ids),
                                "removedQuestionIds": list(e.removed_question_ids)} for e in exam.paper.audit[-20:]],
                "me": None}

    @staticmethod
    def participant(exam: Exam, now: datetime, participant_count: int, media: Mapping[str, MediaRef],
                    participant: Participant) -> dict[str, Any]:
        # The paper is released when the exam starts, and only to students still in it.
        released = exam.status is ExamStatus.LIVE and participant.removed is None
        return {**ExamViews.common(exam, now, participant_count), "role": "participant",
                "questions": [QuestionProjector.student(q, media) for q in exam.paper.questions] if released else [],
                "datasets": [dataset_view(d) for d in exam.datasets] if released else [],
                "me": ParticipantProjector.own(participant)}

    @staticmethod
    def guest(exam: Exam, now: datetime, participant_count: int) -> dict[str, Any]:
        return {**ExamViews.common(exam, now, participant_count), "role": "guest", "questions": [], "datasets": [],
                "me": None}

    @staticmethod
    def status(exam: Exam, now: datetime, participant: Participant | None) -> dict[str, Any]:
        """The cheap poll: everything a waiting or writing student checks every few seconds."""
        schedule = exam.schedule
        return {"roomId": exam.room_id, "status": exam.status.value, "locked": exam.closed_to_new_students,
                "startedAt": iso(exam.started_at), "endedAt": iso(exam.ended_at),
                "remainingSeconds": exam.remaining_seconds(now), "paperVersion": exam.paper.version,
                "durationMinutes": exam.settings.duration_minutes if exam.settings.timed else None,
                "participantCount": exam.member_count,
                "schedule": {"startAt": iso(schedule.start_at), "confirmed": schedule.confirmed} if schedule else None,
                "serverTime": iso(now),
                "me": {"studentId": participant.student_id, "finished": participant.finished,
                       "removed": {"reason": participant.removed.reason, "by": participant.removed.by}
                       if participant.removed else None}
                if participant else None}
