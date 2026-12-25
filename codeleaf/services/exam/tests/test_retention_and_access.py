"""The bounded retention throttle and the shared worker access rule."""

from __future__ import annotations

from datetime import datetime

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.security import Principal
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.domain.errors import ExamNotLiveError, ParticipantRemoved
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus, Operation
from codeleaf.services.exam.domain.participant import Participant, Removal
from codeleaf.services.exam.domain.retention import RetentionPolicy
from codeleaf.services.exam.domain.settings import ExamSettings

ROOM = "12345678901"


def _exam(room_id: str = ROOM, status: ExamStatus = ExamStatus.WAITING) -> Exam:
    return Exam(room_id=room_id, title="Finals", mentor_id="mentor-1", settings=ExamSettings.create(None),
                status=status)


class _Store:
    def __init__(self, fail: int = 0) -> None:
        self.touched: list[str] = []
        self._fail = fail

    def extend_retention(self, room_id: str, expire_at: datetime) -> None:
        if self._fail:
            self._fail -= 1
            raise RuntimeError("mongo is down")
        self.touched.append(room_id)


def _keeper(store: _Store, clock: FrozenClock, **kw: int) -> RetentionKeeper:
    return RetentionKeeper(store, RetentionPolicy(3600), clock, touch_interval_seconds=60, **kw)


def test_a_second_touch_within_the_interval_is_skipped_and_one_after_it_runs() -> None:
    clock, store = FrozenClock(), _Store()
    keeper = _keeper(store, clock)
    keeper.touch(_exam())
    keeper.touch(_exam())
    clock.advance(61)
    keeper.touch(_exam())
    assert store.touched == [ROOM, ROOM]


def test_force_always_touches_and_forget_resets_the_throttle() -> None:
    clock, store = FrozenClock(), _Store()
    keeper = _keeper(store, clock)
    keeper.touch(_exam())
    keeper.touch(_exam(), force=True)
    keeper.forget(ROOM)
    keeper.touch(_exam())
    assert store.touched == [ROOM, ROOM, ROOM]


def test_a_failed_touch_is_retried_on_the_next_call() -> None:
    clock, store = FrozenClock(), _Store(fail=1)
    keeper = _keeper(store, clock)
    keeper.touch(_exam())
    keeper.touch(_exam())
    assert store.touched == [ROOM]


def test_the_throttle_never_remembers_more_than_its_bound() -> None:
    clock, store = FrozenClock(), _Store()
    keeper = _keeper(store, clock, max_tracked_rooms=3)
    for n in range(10):
        keeper.touch(_exam(f"room-{n}"))
    assert len(keeper._touched._entries) <= 3
    keeper.touch(_exam("room-9"))          # still remembered: skipped
    assert store.touched.count("room-9") == 1


# ExamAccess.as_worker ------------------------------------------------------------------------
class _Lifecycle:
    def __init__(self, exam: Exam) -> None:
        self._exam = exam

    def current(self, room_id: str) -> Exam:
        return self._exam


class _Participants:
    def __init__(self, participant: Participant | None) -> None:
        self._participant = participant

    def by_account(self, room_id: str, account_id: str) -> Participant | None:
        return self._participant if self._participant and self._participant.account_id == account_id else None


def _student(removed: bool = False) -> Participant:
    return Participant(ROOM, "aaaaaaaaaaaa", "student-1", "Asha", "21A1", "cse", "a", datetime(2026, 1, 1),
                       removed=Removal("Removed by mentor", datetime(2026, 1, 1)) if removed else None)


def _access(exam: Exam, participant: Participant | None) -> ExamAccess:
    return ExamAccess(_Lifecycle(exam), _Participants(participant))   # type: ignore[arg-type]


def test_the_mentor_may_work_before_the_exam_is_live() -> None:
    viewer = _access(_exam(), None).as_worker(ROOM, Principal("mentor-1", "M", "m@example.com"), Operation.RUN)
    assert viewer.is_mentor


def test_a_student_may_work_only_while_live_and_active() -> None:
    student = Principal("student-1", "Asha", "a@example.com")
    live = _exam(status=ExamStatus.LIVE)
    assert _access(live, _student()).as_worker(ROOM, student, Operation.QUERY).participant is not None
    with pytest.raises(ExamNotLiveError):
        _access(_exam(), _student()).as_worker(ROOM, student, Operation.RUN)
    with pytest.raises(ParticipantRemoved):
        _access(live, _student(removed=True)).as_worker(ROOM, student, Operation.RUN)
