"""Who already sits in an exam or meeting, asked of the services that own the rooms."""

from __future__ import annotations

from collections.abc import Callable

from codeleaf.contracts.exam import ExamDirectory
from codeleaf.contracts.meeting import MeetingAdmin


class RoomSeats:
    def __init__(self, exams: Callable[[], ExamDirectory | None], meetings: Callable[[], MeetingAdmin | None]) -> None:
        self._exams = exams
        self._meetings = meetings

    def in_exam(self, room_id: str, account_id: str) -> bool:
        exams = self._exams()
        return exams is not None and (exams.is_participant_account(room_id, account_id)
                                      or exams.is_mentor(room_id, account_id))

    def in_meeting(self, room_id: str, account_id: str) -> bool:
        meetings = self._meetings()
        return meetings is not None and meetings.is_member(room_id, account_id)
