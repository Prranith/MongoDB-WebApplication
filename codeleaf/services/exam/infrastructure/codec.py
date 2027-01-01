"""Maps domain objects to typed MongoDB documents and back."""

from __future__ import annotations

from typing import Any

from codeleaf.common.clock import as_utc
from codeleaf.contracts.assessment import QuestionType, TemplateType
from codeleaf.contracts.execution import Language
from codeleaf.services.exam.domain.datasets import AnswerKey, DatasetMeta
from codeleaf.services.exam.domain.exam import Exam, TimerBooking
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.domain.paper import (
    CodingPart,
    McqPart,
    Paper,
    PaperAuditEntry,
    QueryPart,
    Question,
    TemplateSpec,
    TestCaseSpec,
)
from codeleaf.services.exam.domain.participant import Participant, Removal, Standing
from codeleaf.services.exam.domain.schedule import Schedule
from codeleaf.services.exam.domain.settings import ExamSettings
from codeleaf.services.exam.domain.submission import GradedAttempt, SubmissionRecord, SubmittedAnswer

_SETTINGS = {"timed": "timed", "duration_minutes": "durationMinutes", "fullscreen_required": "fullscreenRequired",
             "block_copy_paste": "blockCopyPaste", "max_fullscreen_exits": "maxFullscreenExits",
             "max_copy_paste_attempts": "maxCopyPasteAttempts", "reveal_hidden_failures": "revealHiddenFailures",
             "strict_proctoring": "strictProctoring"}


aware = as_utc  # stored times: naive values are read as UTC


# Settings and schedule -----------------------------------------------------
def settings_to_doc(settings: ExamSettings) -> dict[str, Any]:
    return {doc_name: getattr(settings, name) for name, doc_name in _SETTINGS.items()}


def settings_from_doc(doc: dict[str, Any] | None) -> ExamSettings:
    doc = doc or {}
    return ExamSettings.create({name: doc.get(doc_name) for name, doc_name in _SETTINGS.items()})


def schedule_to_doc(schedule: Schedule | None) -> dict[str, Any] | None:
    if schedule is None:
        return None
    return {"startAt": schedule.start_at, "confirmed": schedule.confirmed,
            "tzOffsetMinutes": schedule.tz_offset_minutes, "tzLabel": schedule.tz_label}


def schedule_from_doc(doc: dict[str, Any] | None) -> Schedule | None:
    if not doc or not doc.get("startAt"):
        return None
    return Schedule(aware(doc["startAt"]), bool(doc.get("confirmed")), int(doc.get("tzOffsetMinutes") or 0),
                    str(doc.get("tzLabel") or "UTC"))


# Questions -----------------------------------------------------------------
def question_to_doc(q: Question) -> dict[str, Any]:
    doc: dict[str, Any] = {"id": q.id, "type": q.type.value, "marks": q.marks, "title": q.title, "text": q.text,
                           "mediaIds": list(q.media_ids)}
    if q.mcq:
        doc["mcq"] = {"options": list(q.mcq.options), "correct": list(q.mcq.correct),
                      "multiSelect": q.mcq.multi_select, "partialCredit": q.mcq.partial_credit}
    if q.coding:
        doc["coding"] = {
            "allowedLanguages": [lang.value for lang in q.coding.allowed_languages],
            "templateType": q.coding.template_type.value,
            "templates": {lang.value: {"starterCode": t.starter_code, "driverCode": t.driver_code,
                                       "editorialCode": t.editorial_code} for lang, t in q.coding.templates.items()},
            "testCases": [{"input": c.input, "expectedOutput": c.expected_output, "isSample": c.is_sample}
                          for c in q.coding.test_cases],
        }
        if q.coding.default_language is not None:
            doc["coding"]["defaultLanguage"] = q.coding.default_language.value
    if q.query:
        doc["query"] = {"datasetIds": list(q.query.dataset_ids), "expectedQuery": q.query.expected_query,
                        "orderSensitive": q.query.order_sensitive}
    return doc


def question_from_doc(doc: dict[str, Any]) -> Question:
    mcq = coding = query = None
    if doc.get("mcq"):
        m = doc["mcq"]
        mcq = McqPart(tuple(m.get("options") or ()), tuple(int(i) for i in m.get("correct") or ()),
                      bool(m.get("multiSelect")), bool(m.get("partialCredit")))
    if doc.get("coding"):
        c = doc["coding"]
        coding = CodingPart(
            allowed_languages=tuple(Language(v) for v in c.get("allowedLanguages") or ()),
            test_cases=tuple(TestCaseSpec(t.get("input", ""), t.get("expectedOutput", ""), bool(t.get("isSample")))
                             for t in c.get("testCases") or ()),
            template_type=TemplateType(c.get("templateType") or TemplateType.SCRATCH.value),
            templates={Language(k): TemplateSpec(v.get("starterCode", ""), v.get("driverCode", ""),
                                                 v.get("editorialCode", ""))
                       for k, v in (c.get("templates") or {}).items()},
            default_language=Language(c["defaultLanguage"]) if c.get("defaultLanguage") else None,
        )
    if doc.get("query"):
        qd = doc["query"]
        query = QueryPart(tuple(qd.get("datasetIds") or ()), qd.get("expectedQuery", ""),
                          bool(qd.get("orderSensitive")))
    return Question(id=doc["id"], type=QuestionType(doc["type"]), marks=float(doc.get("marks") or 0),
                    title=doc.get("title", ""), text=doc.get("text", ""),
                    media_ids=tuple(doc.get("mediaIds") or ()), mcq=mcq, coding=coding, query=query)


def audit_to_doc(entry: PaperAuditEntry) -> dict[str, Any]:
    return {"paperVersion": entry.paper_version, "at": entry.at, "by": entry.by,
            "questionCount": entry.question_count, "changedQuestionIds": list(entry.changed_question_ids),
            "removedQuestionIds": list(entry.removed_question_ids)}


def audit_from_doc(doc: dict[str, Any]) -> PaperAuditEntry:
    return PaperAuditEntry(doc.get("paperVersion", ""), aware(doc.get("at")), doc.get("by", ""),
                           int(doc.get("questionCount") or 0), tuple(doc.get("changedQuestionIds") or ()),
                           tuple(doc.get("removedQuestionIds") or ()))


def paper_fields(paper: Paper) -> dict[str, Any]:
    return {"questions": [question_to_doc(q) for q in paper.questions], "paperVersion": paper.version,
            "paperAudit": [audit_to_doc(e) for e in paper.audit]}


# Exams ---------------------------------------------------------------------
def dataset_meta_to_doc(meta: DatasetMeta) -> dict[str, Any]:
    return {"id": meta.id, "name": meta.name, "collection": meta.collection, "docCount": meta.doc_count,
            "createdAt": meta.created_at}


def dataset_meta_from_doc(doc: dict[str, Any]) -> DatasetMeta:
    return DatasetMeta(doc["id"], doc.get("name", ""), doc.get("collection", ""), int(doc.get("docCount") or 0),
                       aware(doc.get("createdAt")))


def timer_to_doc(booking: TimerBooking | None) -> dict[str, Any] | None:
    if booking is None:
        return None
    return {"deadline": booking.deadline, "hopAt": booking.hop_at, "messageId": booking.message_id}


def exam_to_doc(exam: Exam) -> dict[str, Any]:
    return {
        "_id": exam.room_id, "title": exam.title, "mentorId": exam.mentor_id, "status": exam.status.value,
        "settings": settings_to_doc(exam.settings), "locked": exam.locked, "schedule": schedule_to_doc(exam.schedule),
        "startedAt": exam.started_at, "endedAt": exam.ended_at, "endReason": exam.end_reason,
        **paper_fields(exam.paper), "datasets": [dataset_meta_to_doc(m) for m in exam.datasets],
        "memberCount": exam.member_count, "timer": timer_to_doc(exam.timer), "createdAt": exam.created_at,
    }


def exam_from_doc(doc: dict[str, Any]) -> Exam:
    timer = doc.get("timer")
    return Exam(
        room_id=doc["_id"], title=doc.get("title", ""), mentor_id=doc.get("mentorId", ""),
        settings=settings_from_doc(doc.get("settings")), status=ExamStatus(doc.get("status") or "waiting"),
        locked=bool(doc.get("locked")), schedule=schedule_from_doc(doc.get("schedule")),
        started_at=aware(doc.get("startedAt")), ended_at=aware(doc.get("endedAt")),
        end_reason=doc.get("endReason") or "",
        paper=Paper(tuple(question_from_doc(q) for q in doc.get("questions") or ()), doc.get("paperVersion") or "",
                    tuple(audit_from_doc(e) for e in doc.get("paperAudit") or ())),
        datasets=tuple(dataset_meta_from_doc(d) for d in doc.get("datasets") or ()),
        member_count=int(doc.get("memberCount") or 0),
        timer=TimerBooking(int(timer.get("deadline") or 0), int(timer.get("hopAt") or 0), timer.get("messageId", ""))
        if timer else None,
        settle_at=aware(doc.get("settleAt")), created_at=aware(doc.get("createdAt")),
    )


# Participants --------------------------------------------------------------
def participant_id(room_id: str, student_id: str) -> str:
    return f"{room_id}:{student_id}"


def removal_to_doc(removal: Removal) -> dict[str, Any]:
    return {"reason": removal.reason, "at": removal.at, "keepScore": removal.keep_score, "by": removal.by}


def standing_fields(standing: Standing) -> dict[str, Any]:
    return {"score": standing.score, "answered": standing.answered, "correct": standing.correct,
            "lastSubmissionAt": standing.last_submission_at}


def participant_to_doc(p: Participant) -> dict[str, Any]:
    return {"_id": participant_id(p.room_id, p.student_id), "room": p.room_id, "sid": p.student_id,
            "accountId": p.account_id, "name": p.name, "rollNo": p.roll_no, "branch": p.branch,
            "section": p.section, "joinedAt": p.joined_at, "finished": p.finished, "finishedAt": p.finished_at,
            "removed": removal_to_doc(p.removed) if p.removed else None, **standing_fields(p.standing)}


def participant_from_doc(doc: dict[str, Any]) -> Participant:
    removed = doc.get("removed")
    return Participant(
        room_id=doc["room"], student_id=doc["sid"], account_id=doc.get("accountId", ""), name=doc.get("name", ""),
        roll_no=doc.get("rollNo", ""), branch=doc.get("branch", ""), section=doc.get("section", ""),
        joined_at=aware(doc.get("joinedAt")), finished=bool(doc.get("finished")),
        finished_at=aware(doc.get("finishedAt")),
        removed=Removal(removed.get("reason", ""), aware(removed.get("at")), bool(removed.get("keepScore")),
                        removed.get("by", "mentor")) if removed else None,
        standing=Standing(float(doc.get("score") or 0.0), int(doc.get("answered") or 0), int(doc.get("correct") or 0),
                          aware(doc.get("lastSubmissionAt"))),
    )


# Submissions ---------------------------------------------------------------
def answer_to_doc(answer: SubmittedAnswer) -> dict[str, Any]:
    return {"selectedOptions": list(answer.selected_options), "code": answer.code, "language": answer.language,
            "query": answer.query}


def answer_from_doc(doc: dict[str, Any] | None) -> SubmittedAnswer:
    doc = doc or {}
    return SubmittedAnswer(tuple(int(i) for i in doc.get("selectedOptions") or ()), doc.get("code", ""),
                           doc.get("language", ""), doc.get("query", ""))


def graded_to_doc(graded: GradedAttempt) -> dict[str, Any]:
    return {"score": graded.score, "maxScore": graded.max_score, "verdict": graded.verdict,
            "correct": graded.correct, "passed": graded.passed, "total": graded.total, "error": graded.error,
            "runtimeMs": graded.runtime_ms}


def submission_from_doc(doc: dict[str, Any]) -> SubmissionRecord:
    g = doc.get("graded")
    return SubmissionRecord(
        room_id=doc["room"], student_id=doc["sid"], question_id=doc["questionId"],
        question_type=doc.get("questionType", ""), answer=answer_from_doc(doc.get("answer")),
        graded=GradedAttempt(float(g.get("score") or 0), float(g.get("maxScore") or 0), g.get("verdict", ""),
                             bool(g.get("correct")), int(g.get("passed") or 0), int(g.get("total") or 0),
                             g.get("error", ""), int(g.get("runtimeMs") or 0)) if g else None,
        submitted_at=aware(doc.get("submittedAt")), draft_saved_at=aware(doc.get("draftSavedAt")),
    )


# Answer keys ---------------------------------------------------------------
def answer_key_to_doc(room_id: str, key: AnswerKey) -> dict[str, Any]:
    return {"_id": participant_id(room_id, key.question_id), "room": room_id, "questionId": key.question_id,
            "kind": key.kind, "query": key.query, "datasetIds": list(key.dataset_ids), "count": key.count,
            "documents": list(key.documents), "columns": list(key.columns), "rows": [list(r) for r in key.rows],
            "frozenAt": key.frozen_at}


def answer_key_from_doc(doc: dict[str, Any]) -> AnswerKey:
    return AnswerKey(doc["questionId"], doc.get("kind", ""), doc.get("query", ""), tuple(doc.get("datasetIds") or ()),
                     int(doc.get("count") or 0), tuple(doc.get("documents") or ()), tuple(doc.get("columns") or ()),
                     tuple(tuple(r) for r in doc.get("rows") or ()), aware(doc.get("frozenAt")))
