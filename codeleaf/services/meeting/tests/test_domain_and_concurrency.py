"""Roster rules in isolation, and optimistic concurrency against a real (mock) Mongo."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import mongomock
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.events import RecordingEventBus
from codeleaf.services.meeting.application.activity import ActivityService
from codeleaf.services.meeting.application.media import MediaAccess
from codeleaf.services.meeting.application.mutations import MeetingMutator, Retention
from codeleaf.services.meeting.application.roster import RosterService
from codeleaf.services.meeting.domain.activity import default_event_policies
from codeleaf.services.meeting.domain.errors import CannotRemoveHost, MeetingBusy, NotAParticipant
from codeleaf.services.meeting.domain.model import DisplayName, Meeting
from codeleaf.services.meeting.domain.roster import (
    EarliestJoinerSuccession,
    JoinRequest,
    Roster,
    default_join_rules,
)
from codeleaf.services.meeting.infrastructure.mongo_meetings import (
    MongoMeetingActivityLog,
    MongoMeetingStore,
    prepare_meetings,
)

NOW = datetime(2026, 1, 1, tzinfo=UTC)
ROOM = "12345678901"


def _meeting(owner: str = "owner") -> Meeting:
    return Meeting(room_id=ROOM, title="T", owner_account_id=owner, created_at=NOW, active_at=NOW)


def _join(roster: Roster, meeting: Meeting, peer: str, account: str) -> None:
    roster.join(meeting, JoinRequest(peer_id=peer, name=DisplayName(peer), account_id=account, at=NOW))


@pytest.fixture
def roster() -> Roster:
    return Roster(default_join_rules(), EarliestJoinerSuccession())


def test_succession_follows_join_order_not_peer_id(roster: Roster) -> None:
    meeting = _meeting()
    for peer, account in (("zed", "a"), ("mid", "b"), ("abe", "c")):
        _join(roster, meeting, peer, account)
    roster.leave(meeting, "zed", NOW)
    assert meeting.host_peer_id == "mid"


def test_the_host_cannot_remove_themselves(roster: Roster) -> None:
    meeting = _meeting()
    _join(roster, meeting, "p1", "a")
    with pytest.raises(CannotRemoveHost):
        roster.remove(meeting, actor_peer="p1", target_peer="p1", account_id="a", at=NOW)


def test_creator_rejoin_restores_host(roster: Roster) -> None:
    meeting = _meeting(owner="owner")
    _join(roster, meeting, "guest", "g")
    _join(roster, meeting, "c1", "owner")
    assert meeting.host_peer_id == "c1" and meeting.creator_active
    roster.leave(meeting, "c1", NOW)
    assert meeting.host_peer_id == "guest" and not meeting.creator_active
    _join(roster, meeting, "c2", "owner")
    assert meeting.host_peer_id == "c2" and meeting.creator_peer_id == "c2"


# Concurrency ---------------------------------------------------------------------------
class _InterferingStore(MongoMeetingStore):
    """Before the first save, another instance changes the room."""

    def __init__(self, db, interfere) -> None:
        super().__init__(prepare_meetings(db))
        self._interfere = interfere
        self.saves = 0

    def save(self, meeting, *, expected_version, expire_at):
        self.saves += 1
        if self.saves == 1:
            self._interfere()
        return super().save(meeting, expected_version=expected_version, expire_at=expire_at)


class _NoAccountMeetings:
    """``AccountMeetings`` for tests that never delete an account."""

    def involving_account(self, account_id: str) -> list[Meeting]:
        return []


def _service(store, clock, roster, attempts: int = 8) -> RosterService:
    mutator = MeetingMutator(store, Retention(clock, 3600), RecordingEventBus(), attempts=attempts)
    return RosterService(store, _NoAccountMeetings(), mutator, roster, clock, MediaAccess(store, None))


def test_concurrent_joins_are_not_lost(roster: Roster) -> None:
    db = mongomock.MongoClient(tz_aware=True)["codeleaf_meeting"]
    clock = FrozenClock()
    other_instance = _service(MongoMeetingStore(prepare_meetings(db)), clock, roster)
    repository = _InterferingStore(
        db, lambda: other_instance.join(ROOM, peer="peer-b", display_name="B", account_id="b", account_name="B"))
    meeting = _meeting()
    repository.insert(meeting, expire_at=clock.now() + timedelta(hours=1))

    _service(repository, clock, roster).join(ROOM, peer="peer-a", display_name="A", account_id="a",
                                             account_name="A")

    stored = repository.get(ROOM)
    assert set(stored.participants) == {"peer-a", "peer-b"}
    assert stored.host_peer_id == "peer-b"     # B committed first
    assert repository.saves == 2               # A retried on the fresh state


def test_persistent_conflicts_answer_busy(roster: Roster) -> None:
    db = mongomock.MongoClient(tz_aware=True)["codeleaf_meeting"]
    clock = FrozenClock()

    class _AlwaysStale(MongoMeetingStore):
        def save(self, meeting, *, expected_version, expire_at):
            return False

    repository = _AlwaysStale(prepare_meetings(db))
    repository.insert(_meeting(), expire_at=clock.now() + timedelta(hours=1))
    with pytest.raises(MeetingBusy):
        _service(repository, clock, roster, attempts=3).join(ROOM, peer="p", display_name="P", account_id="a",
                                                             account_name="P")


def test_event_appends_do_not_conflict_with_roster_writes(roster: Roster) -> None:
    db = mongomock.MongoClient(tz_aware=True)["codeleaf_meeting"]
    clock = FrozenClock()
    repository = MongoMeetingStore(prepare_meetings(db))
    activity_log = MongoMeetingActivityLog(prepare_meetings(db))
    repository.insert(_meeting(), expire_at=clock.now() + timedelta(hours=1))
    service = _service(repository, clock, roster)
    service.join(ROOM, peer="p1", display_name="One", account_id="a", account_name="One")
    version = repository.get(ROOM).version

    from codeleaf.services.meeting.domain.activity import MeetingEvent

    event = MeetingEvent(id="0000000000001-abcdef01", kind="chat", peer_id="p1", sender_name="One",
                         created_at=clock.now(), payload={"text": "hi"})
    later = clock.now() + timedelta(hours=1)
    assert activity_log.append_event(ROOM, event, account_id="a", keep=10, expire_at=later)
    assert not activity_log.append_event(ROOM, event, account_id="someone-else", keep=10, expire_at=later)
    assert repository.get(ROOM).version == version
    service.join(ROOM, peer="p2", display_name="Two", account_id="b", account_name="Two")
    assert [e.payload for e in activity_log.events(ROOM)] == [{"text": "hi"}]


# Posting when the guarded append misses ----------------------------------------------
class _ScriptedLog:
    """``MeetingActivityLog`` whose appends answer from a script (True = stored)."""

    def __init__(self, *answers: bool) -> None:
        self.answers = list(answers)
        self.stored: list = []
        self.attempts = 0

    def append_event(self, room_id, event, *, account_id, keep, expire_at) -> bool:
        self.attempts += 1
        ok = self.answers.pop(0) if self.answers else False
        if ok:
            self.stored.append(event)
        return ok

    def events(self, room_id):
        return list(self.stored)


class _Rooms:
    def __init__(self, *meetings: Meeting) -> None:
        self.meetings = list(meetings)

    def get(self, room_id: str) -> Meeting | None:
        return self.meetings.pop(0) if len(self.meetings) > 1 else self.meetings[0]

    def exists(self, room_id: str) -> bool:
        return True


def _activity(rooms: _Rooms, log: _ScriptedLog) -> ActivityService:
    clock = FrozenClock(NOW.timestamp())
    return ActivityService(rooms, log, default_event_policies(), Retention(clock, 3600), clock, events_kept=10,
                           id_suffix=lambda: "abcd1234")


def _room_with(roster: Roster, peer: str, account: str, name: str | None = None) -> Meeting:
    meeting = _meeting()
    roster.join(meeting, JoinRequest(peer_id=peer, name=DisplayName(name or peer), account_id=account, at=NOW))
    return meeting


def test_post_retries_once_after_a_rejoin_and_returns_the_stored_event(roster: Roster) -> None:
    before, after = _room_with(roster, "p1", "a", "Old"), _room_with(roster, "p1", "a", "New")
    log = _ScriptedLog(False, True)

    event = _activity(_Rooms(before, after), log).post(ROOM, peer="p1", account_id="a", kind="chat",
                                                       payload={"text": "hi"})

    assert log.attempts == 2 and log.stored == [event]
    assert event.sender_name == "New" and event.payload == {"text": "hi"}


def test_post_answers_busy_when_the_retry_also_misses(roster: Roster) -> None:
    log = _ScriptedLog(False, False)
    with pytest.raises(MeetingBusy):
        _activity(_Rooms(_room_with(roster, "p1", "a")), log).post(ROOM, peer="p1", account_id="a", kind="chat",
                                                                   payload={"text": "hi"})
    assert log.attempts == 2 and log.stored == []


def test_post_reports_a_departed_member_without_retrying(roster: Roster) -> None:
    present, gone = _room_with(roster, "p1", "a"), _meeting()
    log = _ScriptedLog(False, True)
    with pytest.raises(NotAParticipant):
        _activity(_Rooms(present, gone), log).post(ROOM, peer="p1", account_id="a", kind="chat",
                                                   payload={"text": "hi"})
    assert log.attempts == 1 and log.stored == []
