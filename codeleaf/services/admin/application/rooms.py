"""Console use cases for exam rooms and meeting rooms."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from codeleaf.common.errors import NotFound, ValidationFailed
from codeleaf.contracts import room_ids
from codeleaf.contracts.media import MediaContent
from codeleaf.contracts.meeting import MEETING_STATUSES
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.people import AccountNames, user_id_of
from codeleaf.services.admin.domain.model import AdminActor
from codeleaf.services.admin.domain.timeline import CREATED_AT_KEYS, TimePage, merge_newest_first

EXAM_STATUSES = ("waiting", "live", "ended")
EXAM_TIME_KEYS = MEETING_TIME_KEYS = JOB_TIME_KEYS = CREATED_AT_KEYS
EXAM_MEDIA_SCOPE = "exam"
MEDIA_URL = "/api/v1/admin/media/{id}"


def _room(raw: str) -> str:
    room_id = room_ids.normalize(raw)
    if not room_id:
        raise ValidationFailed("A room number is required")
    return room_id


def parse_exam_statuses(raw: str) -> tuple[str, ...]:
    """``""`` (all), one status, or a comma list such as ``"live,waiting"`` (the "active" rooms)."""
    wanted = tuple(dict.fromkeys(part.strip() for part in (raw or "").split(",") if part.strip()))
    unknown = [s for s in wanted if s not in EXAM_STATUSES]
    if unknown:
        raise ValidationFailed(f"status must be one or more of {', '.join(EXAM_STATUSES)}")
    return () if set(wanted) == set(EXAM_STATUSES) else wanted


def media_url(media_id: str) -> str:
    return MEDIA_URL.format(id=media_id)


class ExamAdministration:
    def __init__(self, collaborators: Collaborators, auditor: Auditor, names: AccountNames) -> None:
        self._c = collaborators
        self._auditor = auditor
        self._names = names

    def list(self, *, status: str = "", before: datetime | None = None, limit: int = 50) -> TimePage:
        """Newest first, each with its ``mentor`` (name and e-mail)."""
        statuses = parse_exam_statuses(status)
        exams = self._c.exams.require()
        if len(statuses) <= 1:
            rows = exams.list_exams(status=statuses[0] if statuses else "", before=before, limit=limit + 1)
        else:
            # Each status list is newest first, so the newest limit + 1 of their union are among
            # the first limit + 1 of each: paging by creation time stays exact.
            rows = merge_newest_first([exams.list_exams(status=s, before=before, limit=limit + 1) for s in statuses],
                                      EXAM_TIME_KEYS, limit + 1)
        rows = self._names.attach(rows, id_of=lambda exam: exam.get("mentorId") or "", key="mentor")
        return TimePage.from_overfetch(rows, limit, EXAM_TIME_KEYS)

    def detail(self, raw_room_id: str, *, page: int = 1, limit: int = 25, query: str = "") -> dict[str, Any]:
        detail = self._c.exams.require().exam_detail(_room(raw_room_id), page=max(1, page), limit=limit,
                                                     query=query[:80])
        if detail is None:
            raise NotFound("Exam not found")
        mentor_id = (detail.get("exam") or {}).get("mentorId") or ""
        return {**detail, "mentor": self._names.known([mentor_id]).get(mentor_id)}

    def paper(self, raw_room_id: str) -> dict[str, Any]:
        """Questions (with answers), datasets with sample documents, and the paper audit."""
        paper = self._c.exams.require().exam_paper(_room(raw_room_id))
        if paper is None:
            raise NotFound("Exam not found")
        paper = dict(paper)
        paper["questions"] = [_with_media_urls(q) for q in paper.get("questions", [])]
        return paper

    def media(self, raw_room_id: str) -> dict[str, Any]:
        """Every file uploaded for the exam, with the questions that use it."""
        room_id = _room(raw_room_id)
        library = self._c.media.require()
        paper = self._c.exams.require().exam_paper(room_id)
        if paper is None:
            raise NotFound("Exam not found")
        used_by: dict[str, list[dict[str, str]]] = {}
        for question in paper.get("questions", []):
            for item in question.get("media", []):
                used_by.setdefault(str(item.get("id")), []).append(
                    {"id": str(question.get("id", "")), "title": str(question.get("title", ""))})
        items = [{"id": ref.id, "name": ref.name, "mimeType": ref.mime_type, "size": ref.size,
                  "url": media_url(ref.id), "questions": used_by.get(ref.id, [])}
                 for ref in library.list_scope(EXAM_MEDIA_SCOPE, room_id)]
        known = {i["id"] for i in items}
        missing = [mid for mid in paper.get("mediaIds", []) if mid not in known]
        return {"items": items, "missing": missing}

    def jobs(self, raw_room_id: str, *, before: datetime | None = None, limit: int = 50) -> TimePage:
        rows = self._c.jobs.require().recent(room_id=_room(raw_room_id), before=before, limit=limit + 1)
        rows = self._names.attach(rows, id_of=lambda job: user_id_of(job.get("owner")))
        return TimePage.from_overfetch(rows, limit, JOB_TIME_KEYS)

    def end(self, actor: AdminActor, raw_room_id: str) -> dict[str, Any]:
        exams = self._c.exams.require()
        room_id = _room(raw_room_id)
        return self._auditor.perform(actor, "exam.end", room_id, lambda: exams.force_end(room_id, actor=actor.email))

    def purge(self, actor: AdminActor, raw_room_id: str) -> None:
        exams = self._c.exams.require()
        room_id = _room(raw_room_id)
        self._auditor.perform(actor, "exam.purge", room_id, lambda: exams.purge(room_id, actor=actor.email))


class MediaViewer:
    """Lets an administrator open any stored file (exam question images and the like)."""

    def __init__(self, collaborators: Collaborators) -> None:
        self._c = collaborators

    def read(self, media_id: str) -> MediaContent:
        found = self._c.media.require().read(media_id)
        if found is None:
            raise NotFound("Media not found")
        return found


class MeetingAdministration:
    def __init__(self, collaborators: Collaborators, auditor: Auditor, names: AccountNames) -> None:
        self._c = collaborators
        self._auditor = auditor
        self._names = names

    def list(self, *, before: datetime | None = None, limit: int = 50, status: str = "") -> TimePage:
        """Newest first, each with its ``owner`` (name and e-mail) and who is in the call."""
        if status and status not in MEETING_STATUSES:
            raise ValidationFailed(f"status must be one of {', '.join(MEETING_STATUSES)}")
        meetings = self._c.meetings.require()
        rows = meetings.list_meetings(before=before, limit=limit + 1, status=status) if status \
            else meetings.list_meetings(before=before, limit=limit + 1)
        rows = self._names.attach(rows, id_of=lambda room: room.get("ownerAccountId") or "", key="owner")
        return TimePage.from_overfetch(rows, limit, MEETING_TIME_KEYS)

    def detail(self, raw_room_id: str) -> dict[str, Any]:
        """The room with its ``owner``, and every participant with their ``account`` (one lookup for all)."""
        detail = self._c.meetings.require().meeting_detail(_room(raw_room_id))
        if detail is None:
            raise NotFound("Meeting not found")
        owner_id, inside = detail.get("ownerAccountId") or "", detail.get("participants") or []
        people = self._names.known([owner_id, *(p.get("accountId") or "" for p in inside)])
        return {**detail, "owner": people.get(owner_id),
                "participants": [{**p, "account": people.get(p.get("accountId") or "")} for p in inside]}

    def events(self, raw_room_id: str, *, kind: str = "", limit: int = 100) -> dict[str, Any]:
        """The room's newest stored events, optionally of one kind, and how many there are of each."""
        detail = self.detail(raw_room_id)
        rows = [e for e in detail.get("events") or [] if not kind or e.get("kind") == kind]
        return {"items": rows[:limit], "counts": detail.get("eventCounts") or {}}

    def remove_participant(self, actor: AdminActor, raw_room_id: str, peer_id: str, *, bar_account: bool) -> None:
        meetings = self._c.meetings.require()
        room_id = _room(raw_room_id)
        detail = meetings.meeting_detail(room_id) or {}
        person = next((p for p in detail.get("participants") or [] if p.get("peerId") == peer_id), {})
        self._auditor.perform(
            actor, "meeting.remove_participant", room_id,
            lambda: meetings.remove_participant(room_id, peer_id, bar_account=bar_account, actor=actor.email),
            metadata={"peerId": peer_id, "name": person.get("name"), "accountId": person.get("accountId"),
                      "barAccount": bar_account})

    def close(self, actor: AdminActor, raw_room_id: str) -> None:
        meetings = self._c.meetings.require()
        room_id = _room(raw_room_id)
        self._auditor.perform(actor, "meeting.close", room_id, lambda: meetings.close(room_id, actor=actor.email))

    def delete(self, actor: AdminActor, raw_room_id: str) -> None:
        meetings = self._c.meetings.require()
        room_id = _room(raw_room_id)
        self._auditor.perform(actor, "meeting.delete", room_id, lambda: meetings.delete(room_id, actor=actor.email))


def _with_media_urls(question: dict[str, Any]) -> dict[str, Any]:
    media = [{**item, "url": media_url(str(item.get("id")))} for item in question.get("media", []) if item.get("id")]
    return {**question, "media": media}
