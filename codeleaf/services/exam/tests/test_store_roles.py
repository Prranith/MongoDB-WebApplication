"""The exam's persistence roles: each Mongo adapter plays exactly its port, over a shared collection."""

from __future__ import annotations

import inspect
from datetime import UTC, datetime, timedelta

import mongomock
import pytest

from codeleaf.services.exam.application import ports
from codeleaf.services.exam.application.stores import ExamStores
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import ExamStatus
from codeleaf.services.exam.domain.participant import Participant, Removal, Standing
from codeleaf.services.exam.domain.settings import ExamSettings
from codeleaf.services.exam.infrastructure.mongo_stores import build_mongo_stores

NOW = datetime(2026, 1, 1, tzinfo=UTC)
#: mongomock enforces TTL indexes against the wall clock, so retention ends in the real future.
LATER = datetime.now(UTC) + timedelta(days=1)
ROOM = "12345678901"

#: ExamStores field -> the port its adapter must implement, and nothing more.
ROLES = {
    "exams": ports.ExamReader, "transitions": ports.ExamTransitions, "editor": ports.ExamEditor,
    "dataset_links": ports.DatasetLinks, "timers": ports.TimerBookings, "seats": ports.SeatLedger,
    "settlements": ports.SettlementBookings,
    "catalog": ports.ExamCatalog, "participants": ports.ParticipantLookup,
    "participant_writes": ports.ParticipantStore, "standings": ports.StandingWriter, "roster": ports.RoomRoster,
    "accounts": ports.ParticipantAccounts,
}


def _public_methods(cls: type) -> set[str]:
    return {name for name, _ in inspect.getmembers(cls, inspect.isfunction) if not name.startswith("_")}


@pytest.fixture
def stores() -> ExamStores:
    return build_mongo_stores(mongomock.MongoClient(tz_aware=True)["codeleaf_exam"])


def _exam(room_id: str = ROOM, mentor: str = "mentor-1") -> Exam:
    return Exam(room_id=room_id, title="Finals", mentor_id=mentor, settings=ExamSettings.create(None), created_at=NOW)


def _student(sid: str, account: str, roll: str, minutes: int = 0) -> Participant:
    return Participant(ROOM, sid, account, f"Student {sid}", roll, "cse", "a", NOW + timedelta(minutes=minutes))


@pytest.mark.parametrize("field", sorted(ROLES))
def test_each_adapter_offers_exactly_its_role(stores: ExamStores, field: str) -> None:
    adapter, port = getattr(stores, field), ROLES[field]
    assert _public_methods(type(adapter)) == _public_methods(port)


def test_roles_share_one_exam_document(stores: ExamStores) -> None:
    assert stores.editor.insert(_exam(), expire_at=LATER)
    assert not stores.editor.insert(_exam(), expire_at=LATER)          # the room number is taken

    waiting = (ExamStatus.WAITING,)
    assert stores.transitions.start(ROOM, started_at=NOW, auto=False, clear_schedule=False, from_statuses=waiting)
    assert not stores.transitions.start(ROOM, started_at=NOW, auto=False, clear_schedule=False,
                                        from_statuses=waiting)   # exactly once
    assert stores.exams.get(ROOM).status is ExamStatus.LIVE
    assert stores.catalog.count_by_status()[ExamStatus.LIVE.value] == 1
    assert [e.room_id for e in stores.catalog.hosted_by("mentor-1")] == [ROOM]


def test_seat_ledger_never_passes_capacity_or_zero(stores: ExamStores) -> None:
    stores.editor.insert(_exam(), expire_at=LATER)

    assert [stores.seats.claim_seat(ROOM, 2) for _ in range(3)] == [True, True, False]
    for _ in range(3):
        stores.seats.release_seat(ROOM)
    assert stores.exams.get(ROOM).member_count == 0


def test_participant_roles_share_one_collection(stores: ExamStores) -> None:
    assert stores.participant_writes.insert(_student("s1", "acct-1", "21A1"), expire_at=LATER)
    assert stores.participant_writes.insert(_student("s2", "acct-2", "21A2", minutes=1), expire_at=LATER)
    assert not stores.participant_writes.insert(_student("s3", "acct-1", "21A3"), expire_at=LATER)   # same account

    stores.participant_writes.remove(ROOM, "s2", Removal("left", NOW), finish=True)
    stores.standings.set_standings(ROOM, {"s1": Standing(score=5.0, answered=1, correct=1)})

    assert stores.participants.by_account(ROOM, "acct-1").standing.score == 5.0
    assert [p.student_id for p in stores.roster.page(ROOM, limit=10, state="removed")] == ["s2"]
    assert [p.student_id for p in stores.roster.recent(ROOM, 1)] == ["s2"]
    assert stores.roster.count(ROOM) == 2 and stores.accounts.count_all() == 2
    assert stores.accounts.unlink_account("acct-1") == 1
    assert stores.participants.by_account(ROOM, "acct-1") is None
    assert stores.accounts.of_account("acct-2")[0].student_id == "s2"
