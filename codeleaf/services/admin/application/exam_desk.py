"""Console use cases that run an exam (backed by ``ExamOperations``), each audited with what changed."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from datetime import datetime
from typing import Any

from codeleaf.contracts.exam import ExamOperations
from codeleaf.services.admin.application.audit import Auditor, changes
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.people import AccountNames
from codeleaf.services.admin.domain.model import AdminActor

_EXAM_FACTS = ("title", "status", "lockedByMentor", "schedule", "startedAt")
_PERSON_FACTS = ("removed", "finished")


class ExamDesk:
    def __init__(self, collaborators: Collaborators, auditor: Auditor, names: AccountNames) -> None:
        self._c = collaborators
        self._auditor = auditor
        self._names = names

    # Reads --------------------------------------------------------------------------
    def exam(self, room_id: str) -> dict[str, Any]:
        return self._desk.exam(room_id)

    def participants(self, room_id: str, **question: Any) -> dict[str, Any]:
        return self._desk.participants(room_id, **question)

    def submissions(self, room_id: str, student_id: str) -> dict[str, Any]:
        """The student, with whose account it is, and every answer."""
        work = self._desk.submissions(room_id, student_id)
        participant = self._names.attach([work["participant"]], id_of=lambda p: p.get("accountId"), key="account")[0]
        return {**work, "participant": participant}

    def results(self, room_id: str) -> dict[str, Any]:
        return self._desk.results(room_id)

    # The exam -----------------------------------------------------------------------
    def edit(self, actor: AdminActor, room_id: str, *, title: str | None,
             settings: Mapping[str, Any]) -> dict[str, Any]:
        """The settings first: they are the part the exam's state may refuse, and then nothing is changed."""
        desk = self._desk

        def apply() -> dict[str, Any]:
            result = desk.update_settings(room_id, settings) if settings else None
            return desk.rename(room_id, title) if title is not None else result or desk.exam(room_id)

        return self._change(actor, "exam.update", room_id, apply)

    def schedule(self, actor: AdminActor, room_id: str, *, start_at: datetime | None, confirmed: bool,
                 tz_offset_minutes: int, tz_label: str) -> dict[str, Any]:
        return self._change(actor, "exam.schedule", room_id, lambda: self._desk.set_schedule(
            room_id, start_at=start_at, confirmed=confirmed, tz_offset_minutes=tz_offset_minutes, tz_label=tz_label))

    def start(self, actor: AdminActor, room_id: str) -> dict[str, Any]:
        return self._change(actor, "exam.start", room_id, lambda: self._desk.start(room_id))

    def extend(self, actor: AdminActor, room_id: str, minutes: int) -> dict[str, Any]:
        return self._change(actor, "exam.extend", room_id, lambda: self._desk.extend(room_id, minutes),
                            minutes=minutes)

    def lock(self, actor: AdminActor, room_id: str, locked: bool) -> dict[str, Any]:
        return self._change(actor, "exam.lock" if locked else "exam.unlock", room_id,
                            lambda: self._desk.set_locked(room_id, locked))

    # Its students ------------------------------------------------------------------------
    def remove(self, actor: AdminActor, room_id: str, student_id: str, *, reason: str,
               keep_score: bool) -> dict[str, Any]:
        return self._change_person(actor, "exam.remove_participant", room_id, student_id,
                                   lambda: self._desk.remove_participant(room_id, student_id, reason=reason,
                                                                         keep_score=keep_score))

    def reinstate(self, actor: AdminActor, room_id: str, student_id: str) -> dict[str, Any]:
        return self._change_person(actor, "exam.reinstate_participant", room_id, student_id,
                                   lambda: self._desk.reinstate_participant(room_id, student_id))

    def submit_for(self, actor: AdminActor, room_id: str, student_id: str) -> dict[str, Any]:
        return self._change_person(actor, "exam.submit_for_participant", room_id, student_id,
                                   lambda: self._desk.submit_for(room_id, student_id))

    @property
    def _desk(self) -> ExamOperations:
        return self._c.exam_desk.require()

    def _change(self, actor: AdminActor, action: str, room_id: str, operation: Callable[[], dict[str, Any]],
                **facts: Any) -> dict[str, Any]:
        desk, before = self._desk, {}

        def run() -> dict[str, Any]:
            before.update(_facts(desk.exam(room_id)))
            return operation()

        return self._auditor.perform(actor, action, room_id, run, metadata=facts,
                                     describe=lambda after: changes(before, _facts(after)))

    def _change_person(self, actor: AdminActor, action: str, room_id: str, student_id: str,
                       operation: Callable[[], dict[str, Any]]) -> dict[str, Any]:
        desk, before = self._desk, {}

        def run() -> dict[str, Any]:
            before.update(desk.submissions(room_id, student_id)["participant"])
            return operation()

        return self._auditor.perform(
            actor, action, room_id, run, metadata={"studentId": student_id},
            describe=lambda after: {"name": after.get("name"), "accountId": before.get("accountId"),
                                    **changes(before, after, _PERSON_FACTS)})


def _facts(exam: Mapping[str, Any]) -> dict[str, Any]:
    return {**{name: exam.get(name) for name in _EXAM_FACTS}, **(exam.get("settings") or {})}
