"""Who is in the exam: the mentor's full, paged roster and the students' waiting-room preview."""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.pagination import trim_overfetch
from codeleaf.common.security import Principal
from codeleaf.contracts.proctoring import ViolationCounts
from codeleaf.services.exam.application.access import ExamAccess, Viewer
from codeleaf.services.exam.application.paging import decode_position
from codeleaf.services.exam.application.ports import RoomRoster, ViolationCounter
from codeleaf.services.exam.domain.participant import Participant

#: Students in the waiting room see the latest arrivals, not every name.
STUDENT_PREVIEW = 100


@dataclass(frozen=True)
class ParticipantPage:
    items: list[Participant]
    total: int
    next_cursor: str | None = None
    violations: dict[str, ViolationCounts] | None = None


class ParticipantListing:
    """Lists a room's participants for the caller's role (with violation counts for the mentor)."""

    def __init__(self, access: ExamAccess, roster: RoomRoster, violations: ViolationCounter) -> None:
        self._access = access
        self._roster = roster
        self._violations = violations

    def list(self, room_id: str, principal: Principal, *, limit: int = 100, cursor: str | None = None,
             state: str = "") -> tuple[Viewer, ParticipantPage]:
        viewer = self._access.as_mentor_or_participant(room_id, principal)
        room = viewer.exam.room_id
        total = self._roster.count(room)
        if not viewer.is_mentor:
            return viewer, ParticipantPage(self._roster.recent(room, STUDENT_PREVIEW), total)
        after = decode_position(cursor, "joinedAt", "sid")
        items = self._roster.page(room, limit=limit + 1, after=after, state=state)
        items, next_cursor = trim_overfetch(items, limit,
                                            lambda p: {"joinedAt": p.joined_at.isoformat(), "sid": p.student_id})
        return viewer, ParticipantPage(items, total, next_cursor, self.violations(room, items))

    def violations(self, room_id: str, participants: list[Participant]) -> dict[str, ViolationCounts]:
        return self._violations.counts_for(room_id, [p.student_id for p in participants])
