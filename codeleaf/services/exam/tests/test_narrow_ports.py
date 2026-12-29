"""Use cases run against in-memory fakes of only the narrow ports they declare."""

from __future__ import annotations

from datetime import datetime

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import Conflict
from codeleaf.common.events import RecordingEventBus
from codeleaf.common.security import Principal
from codeleaf.contracts.events import ExamPurged
from codeleaf.services.exam.application.participation import Participation
from codeleaf.services.exam.application.removal import ExamRemoval
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.participant import JoinForm, Participant
from codeleaf.services.exam.domain.retention import RetentionPolicy
from codeleaf.services.exam.domain.settings import ExamSettings

ROOM = "12345678901"


class _Access:
    """Stands in for ``ExamAccess``: the exam is always found."""

    def __init__(self, exam: Exam) -> None:
        self._exam = exam

    def exam(self, room_id: str) -> Exam:
        return self._exam


class _NoMatches:
    """``ParticipantLookup`` for an empty room."""

    def get(self, room_id: str, student_id: str) -> Participant | None:
        return None

    def by_account(self, room_id: str, account_id: str) -> Participant | None:
        return None

    def matching(self, room_id: str, *, roll_no: str, account_id: str) -> list[Participant]:
        return []


class _AlwaysRaced:
    """``ParticipantStore`` whose inserts always lose a race to a concurrent join."""

    def insert(self, participant: Participant, *, expire_at: datetime) -> bool:
        return False


class _CountingSeats:
    """``SeatLedger`` that records claims and releases."""

    def __init__(self) -> None:
        self.claimed = 0
        self.released = 0

    def claim_seat(self, room_id: str, capacity: int) -> bool:
        self.claimed += 1
        return True

    def release_seat(self, room_id: str) -> None:
        self.released += 1


class _RoomData:
    """``RoomDataStore`` that records deletions."""

    def __init__(self) -> None:
        self.deleted: list[str] = []

    def extend_retention(self, room_id: str, expire_at: datetime) -> None:
        pass

    def delete_room(self, room_id: str) -> None:
        self.deleted.append(room_id)


class _Catalog:
    """The one ``ExamCatalog`` query account deletion uses."""

    def __init__(self, hosted: list[Exam]) -> None:
        self._hosted = hosted

    def hosted_by(self, user_id: str, *, limit: int = 200) -> list[Exam]:
        return [e for e in self._hosted if e.mentor_id == user_id][:limit]


class _Accounts:
    def __init__(self) -> None:
        self.unlinked: list[str] = []

    def unlink_account(self, account_id: str) -> int:
        self.unlinked.append(account_id)
        return 1


def _exam(room_id: str = ROOM, mentor: str = "mentor-1") -> Exam:
    return Exam(room_id=room_id, title="Finals", mentor_id=mentor, settings=ExamSettings.create(None))


def _retention(clock: FrozenClock, store: _RoomData) -> RetentionKeeper:
    return RetentionKeeper(store, RetentionPolicy(3600), clock, touch_interval_seconds=60)


def test_a_join_that_keeps_losing_races_gives_every_seat_back() -> None:
    clock, seats = FrozenClock(), _CountingSeats()
    participation = Participation(_NoMatches(), _AlwaysRaced(), seats, _Access(_exam()), clock,
                                  _retention(clock, _RoomData()), None, capacity=10)   # type: ignore[arg-type]

    with pytest.raises(Conflict):
        participation.join(ROOM, Principal("student-1", "Asha", "asha@example.com"), JoinForm("Asha", "21A1", "CSE"))

    assert seats.claimed == 3 and seats.released == 3


def test_account_deletion_purges_hosted_exams_and_unlinks_the_account() -> None:
    clock, room_data, accounts, events = FrozenClock(), _RoomData(), _Accounts(), RecordingEventBus()
    hosted = [_exam("11111111111"), _exam("22222222222"), _exam("33333333333", mentor="someone-else")]
    removal = ExamRemoval(_Access(_exam()), room_data, _Catalog(hosted), accounts, _retention(clock, room_data),
                          events)

    removal.on_user_deleted("mentor-1")

    assert room_data.deleted == ["11111111111", "22222222222"]
    assert [e.room_id for e in events.of_type(ExamPurged)] == ["11111111111", "22222222222"]
    assert accounts.unlinked == ["mentor-1"]
