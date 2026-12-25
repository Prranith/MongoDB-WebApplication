"""The meeting's persistence roles: each Mongo adapter plays exactly its port, over one collection."""

from __future__ import annotations

import inspect
from datetime import UTC, datetime, timedelta

import mongomock
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.services.meeting.application import ports
from codeleaf.services.meeting.domain.activity import MeetingEvent
from codeleaf.services.meeting.domain.model import Meeting, Participant
from codeleaf.services.meeting.infrastructure.mongo_meetings import (
    MongoMeetingActivityLog,
    MongoMeetingCatalog,
    MongoMeetingStore,
    prepare_meetings,
)

ROOM = "12345678901"


def _public_methods(cls: type) -> set[str]:
    return {name for name, _ in inspect.getmembers(cls, inspect.isfunction) if not name.startswith("_")}


@pytest.mark.parametrize(("adapter", "port"), [
    (MongoMeetingStore, ports.MeetingStore),
    (MongoMeetingActivityLog, ports.MeetingActivityLog),
    (MongoMeetingCatalog, ports.MeetingCatalog),
])
def test_each_adapter_offers_exactly_its_role(adapter: type, port: type) -> None:
    assert _public_methods(adapter) == _public_methods(port)


def test_the_roles_share_one_collection() -> None:
    clock = FrozenClock()
    meetings = prepare_meetings(mongomock.MongoClient(tz_aware=True)["codeleaf_meeting"])
    store, log, catalog = MongoMeetingStore(meetings, clock), MongoMeetingActivityLog(meetings), \
        MongoMeetingCatalog(meetings)
    now, later = clock.now(), datetime.now(UTC) + timedelta(hours=1)
    meeting = Meeting(room_id=ROOM, title="T", owner_account_id="owner", created_at=now, active_at=now)
    meeting.participants["p1"] = Participant(peer_id="p1", name="One", account_id="a", is_creator=False,
                                             joined_at=now, join_order=1, last_seen=now)
    assert store.insert(meeting, expire_at=later)

    event = MeetingEvent(id="0000000000001-abcdef01", kind="chat", peer_id="p1", sender_name="One", created_at=now,
                         payload={"text": "hi"})
    assert log.append_event(ROOM, event, account_id="a", keep=10, expire_at=later)

    assert log.event_counts(ROOM) == {"chat": 1}
    assert [m.room_id for m in catalog.involving_account("a")] == [ROOM]
    assert [m.room_id for m in catalog.list_recent(before=None, limit=10, is_open=True)] == [ROOM]
    assert catalog.totals() == {"meetings": 1, "participants": 1, "open": 1, "openParticipants": 1}
    assert store.mark_ended(ROOM, at=now) and store.get(ROOM).ended_at is not None
    assert [m.room_id for m in catalog.list_recent(before=None, limit=10, is_open=False)] == [ROOM]
    assert catalog.totals()["open"] == 0
    assert store.exists(ROOM)
