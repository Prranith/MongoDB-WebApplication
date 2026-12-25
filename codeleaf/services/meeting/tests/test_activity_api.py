"""Chat, reactions and participant events."""

from __future__ import annotations

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.room_ids import RoomIdRegistry
from codeleaf.services.meeting.tests.conftest import FakeRoomIdRegistry, MeetingClient


@pytest.fixture
def joined(room, alice, bob) -> str:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    return room


def test_chat_events_get_server_owned_fields(joined, alice) -> None:
    response = alice.event(joined, "peer-alice", "chat",
                           {"text": " hello ", "peerId": "spoof", "createdAt": "1999", "from": "Mallory"})
    assert response.status_code == 201
    event = response.json()
    assert event["type"] == "chat" and event["peerId"] == "peer-alice" and event["senderName"] == "Alice"
    assert event["payload"] == {"text": "hello"}
    assert event["createdAt"].endswith("Z") and event["id"]


def test_events_are_listed_after_since(harness, joined, alice, bob) -> None:
    first = alice.event(joined, "peer-alice", "chat", {"text": "one"}).json()
    harness.clock.advance(1)
    bob.event(joined, "peer-bob", "reaction", {"emoji": "👍"})
    harness.clock.advance(1)
    alice.event(joined, "peer-alice", "participant", {"action": "hand-raised"})

    everything = bob.events(joined, "peer-bob").json()
    assert [e["type"] for e in everything["items"]] == ["chat", "reaction", "participant"]
    assert everything["nextCursor"] is None

    after = bob.events(joined, "peer-bob", since=first["id"]).json()["items"]
    assert [e["type"] for e in after] == ["reaction", "participant"]

    by_time = bob.events(joined, "peer-bob", since=first["createdAt"]).json()["items"]
    assert [e["type"] for e in by_time] == ["reaction", "participant"]

    reactions = bob.events(joined, "peer-bob", type="reaction").json()["items"]
    assert [e["payload"] for e in reactions] == [{"emoji": "👍"}]


def test_event_pages_continue_with_next_cursor(harness, joined, alice) -> None:
    for n in range(3):
        alice.event(joined, "peer-alice", "chat", {"text": f"m{n}"})
        harness.clock.advance(1)
    page = alice.events(joined, "peer-alice", limit=2).json()
    assert [e["payload"]["text"] for e in page["items"]] == ["m0", "m1"]
    rest = alice.events(joined, "peer-alice", since=page["nextCursor"]).json()
    assert [e["payload"]["text"] for e in rest["items"]] == ["m2"]


def test_private_chat_is_only_visible_to_sender_and_target(harness, joined, alice, bob, carol) -> None:
    carol.join(joined, "peer-carol")
    alice.event(joined, "peer-alice", "chat", {"text": "psst", "targetPeerId": "peer-bob"})
    assert len(alice.events(joined, "peer-alice").json()["items"]) == 1
    assert len(bob.events(joined, "peer-bob").json()["items"]) == 1
    assert carol.events(joined, "peer-carol").json()["items"] == []


def test_chat_text_is_limited_to_2000_characters(joined, alice) -> None:
    response = alice.event(joined, "peer-alice", "chat", {"text": "x" * 2001})
    assert response.status_code == 422


def test_payloads_are_limited_to_4kb(joined, alice) -> None:
    response = alice.event(joined, "peer-alice", "participant", {"action": "x", "junk": "y" * 5000})
    assert response.status_code == 413 and response.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_unknown_event_types_are_rejected(joined, alice) -> None:
    response = alice.event(joined, "peer-alice", "screen-share", {})
    assert response.status_code == 422 and response.json()["error"]["code"] == "UNSUPPORTED_EVENT"


def test_only_participants_post_and_read_events(joined, carol, bob) -> None:
    assert carol.event(joined, "peer-carol", "chat", {"text": "hi"}).status_code == 403
    assert carol.events(joined, "peer-carol").status_code == 403
    assert carol.event(joined, "peer-bob", "chat", {"text": "hi"}).status_code == 403   # Bob's peer


def test_events_are_capped_per_type() -> None:
    registry = FakeRoomIdRegistry()
    harness = Harness(services=["meeting"], fakes={RoomIdRegistry: registry}, env={"MEETING_EVENTS_KEPT": "50"})
    alice = MeetingClient(harness, "u-alice", "Alice")
    room = alice.create().json()["roomId"]
    alice.join(room, "peer-alice")
    for n in range(55):
        alice.event(room, "peer-alice", "chat", {"text": f"m{n}"})
        harness.clock.advance(0.01)
    items = alice.events(room, "peer-alice", limit=500).json()["items"]
    assert len(items) == 50 and items[0]["payload"]["text"] == "m5"


def test_events_are_rate_limited() -> None:
    registry = FakeRoomIdRegistry()
    harness = Harness(services=["meeting"], fakes={RoomIdRegistry: registry},
                      settings={"rate_limits_enabled": True})
    alice = MeetingClient(harness, "u-alice", "Alice")
    room = alice.create().json()["roomId"]
    alice.join(room, "peer-alice")
    statuses = [alice.event(room, "peer-alice", "reaction", {"emoji": "🎉"}).status_code for _ in range(21)]
    assert statuses.count(201) == 20 and statuses[-1] == 429


def test_admin_detail_carries_the_event_log_newest_first(harness, joined, alice, bob) -> None:
    from codeleaf.contracts.meeting import MeetingAdmin

    alice.event(joined, "peer-alice", "chat", {"text": "one"})
    harness.clock.advance(1)
    bob.event(joined, "peer-bob", "reaction", {"emoji": "👍"})

    detail = harness.container.resolve(MeetingAdmin).meeting_detail(joined)
    assert [(e["kind"], e["peerId"]) for e in detail["events"]] == [("reaction", "peer-bob"), ("chat", "peer-alice")]
    assert detail["events"][1]["payload"] == {"text": "one"} and detail["isOpen"] is True


def test_admin_lists_open_and_closed_rooms_separately(harness, alice) -> None:
    from codeleaf.common.errors import ValidationFailed
    from codeleaf.contracts.meeting import MeetingAdmin

    admin = harness.container.resolve(MeetingAdmin)
    busy = alice.create(title="Busy").json()["roomId"]
    harness.clock.advance(1)
    idle = alice.create(title="Idle").json()["roomId"]
    harness.clock.advance(1)
    ended = alice.create(title="Ended").json()["roomId"]
    alice.join(busy, "peer-alice")
    admin.close(ended, actor="admin:ops")

    # A fresh, still empty room is open; only an operator-closed room is closed (as before).
    assert [m["roomId"] for m in admin.list_meetings(status="open")] == [idle, busy]
    assert [m["roomId"] for m in admin.list_meetings(status="closed")] == [ended]
    assert [m["roomId"] for m in admin.list_meetings()] == [ended, idle, busy]
    assert admin.stats() == {"meetings": 3, "participants": 1, "open": 2, "openParticipants": 1}
    with pytest.raises(ValidationFailed):
        admin.list_meetings(status="paused")
