"""Plugins the exam service registers with generic services at start-up."""

from __future__ import annotations

from codeleaf.common.security import Principal
from codeleaf.contracts.exam import ExamDirectory
from codeleaf.contracts.room_ids import normalize
from codeleaf.services.exam.application.ports import ExamReader


class ExamRoomDirectory:
    """``contracts.room_ids.RoomDirectory``: lets the registry know which numbers exams use."""

    def __init__(self, exams: ExamReader) -> None:
        self._exams = exams

    def room_exists(self, room_id: str) -> bool:
        return self._exams.exists(normalize(room_id))


class ExamMediaPolicy:
    """``contracts.media.MediaAccessPolicy`` for scope kind ``exam``:
    the mentor uploads; the mentor or a participant account views."""

    def __init__(self, directory: ExamDirectory) -> None:
        self._directory = directory

    def can_upload(self, principal: Principal, scope_id: str) -> bool:
        return self._directory.is_mentor(scope_id, principal.user_id)

    def can_view(self, principal: Principal, scope_id: str) -> bool:
        return (self._directory.is_mentor(scope_id, principal.user_id)
                or self._directory.is_participant_account(scope_id, principal.user_id))
