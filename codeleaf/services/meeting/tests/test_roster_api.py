"""Creating, joining, leaving and host controls through the HTTP API."""

from __future__ import annotations

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.events import MeetingClosed, UserDeleted
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.contracts.room_ids import RoomIdRegistry, RoomKind
from codeleaf.services.meeting.domain.errors import MeetingNotFound
from codeleaf.services.meeting.tests.conftest import MeetingClient


def _code(response) -> str:
    return response.json()["error"]["code"]


# Creating -----------------------------------------------------------------------
def test_creating_requires_sign_in(harness: Harness) -> None:
    response = harness.anonymous().post("/api/v1/meetings", json={"title": "x"})
    assert response.status_code == 401


def test_create_allocates_a_number_and_defaults_the_title(alice) -> None:
    response = alice.create(title="   ")
    assert response.status_code == 201
    body = response.json()
    assert body["title"] == "CodeLeaf Meeting"
    assert len(body["roomId"]) == 11
    assert body["display"] == f"{body['roomId'][:3]} {body['roomId'][3:7]} {body['roomId'][7:]}"
    assert body["createdAt"].endswith("Z")


def test_create_redeems_a_reservation(alice) -> None:
    reservation = alice.client.post("/api/v1/meetings/reservations").json()
    response = alice.create(title="Team", roomId=reservation["display"], reservationToken=reservation["token"])
    assert response.status_code == 201
    assert response.json()["roomId"] == reservation["roomId"]


def test_an_invalid_reservation_falls_back_to_a_fresh_number(alice) -> None:
    reservation = alice.client.post("/api/v1/meetings/reservations").json()
    response = alice.create(roomId=reservation["roomId"], reservationToken="wrong")
    assert response.status_code == 201
    assert response.json()["roomId"] != reservation["roomId"]


def test_a_room_id_without_its_reservation_token_is_rejected(alice) -> None:
    assert alice.create(roomId="12345678999").status_code == 422


def test_the_room_registry_can_see_meeting_numbers(harness, registry, room) -> None:
    directory = registry.directories[RoomKind.MEETING]
    assert directory.room_exists(room)
    assert not directory.room_exists("98765432101")


# Joining ------------------------------------------------------------------------
def test_first_joiner_becomes_host(room, bob) -> None:
    body = bob.join(room, "peer-bob").json()
    assert body["isHost"] is True and body["hostPeerId"] == "peer-bob" and body["participantCount"] == 1


def test_creator_becomes_host_on_joining_and_takes_it_back_on_return(room, alice, bob) -> None:
    bob.join(room, "peer-bob")
    joined = alice.join(room, "peer-alice").json()
    assert joined["isHost"] is True and joined["isCreator"] is True

    alice.leave(room, "peer-alice")
    assert bob.status(room, "peer-bob").json()["isHost"] is True

    back = alice.join(room, "peer-alice-2").json()
    assert back["isHost"] is True and back["hostPeerId"] == "peer-alice-2"


def test_rejoining_with_the_same_peer_is_a_heartbeat(room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    again = bob.join(room, "peer-bob").json()
    assert again["participantCount"] == 2 and again["isHost"] is False


def test_joining_a_missing_room_is_not_found(bob) -> None:
    response = bob.join("99999999999", "peer-bob")
    assert response.status_code == 404 and _code(response) == "MEETING_NOT_FOUND"


def test_one_account_cannot_join_twice(room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    response = alice.join(room, "peer-alice-2")
    assert response.status_code == 403 and _code(response) == "CREATOR_ALREADY_PRESENT"
    bob.join(room, "peer-bob")
    response = bob.join(room, "peer-bob-2")
    assert response.status_code == 403 and _code(response) == "ACCOUNT_ALREADY_JOINED"


def test_a_stale_window_of_the_same_account_is_replaced(harness, room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    harness.clock.advance(30)
    alice.join(room, "peer-alice")          # Alice keeps heartbeating; Bob's tab crashed
    harness.clock.advance(40)
    response = bob.join(room, "peer-bob-new")
    assert response.status_code == 200
    assert alice.peers(room, "peer-alice").json()["peerIds"] == ["peer-bob-new"]


def test_display_names_are_unique_ignoring_case_and_spacing(room, alice, bob) -> None:
    alice.join(room, "peer-alice", "Ada  Lovelace")
    response = bob.join(room, "peer-bob", " ada lovelace ")
    assert response.status_code == 409 and _code(response) == "DISPLAY_NAME_TAKEN"


def test_invalid_peer_ids_are_rejected(room, bob) -> None:
    assert bob.join(room, "bad.peer$").status_code == 422


# Leaving and host hand-over -----------------------------------------------------------
def test_host_passes_to_the_earliest_remaining_joiner(room, bob, carol, harness) -> None:
    dave = harness.login_as("u-dave", name="Dave")
    bob.join(room, "peer-bob")
    carol.join(room, "peer-carol")
    dave.post(f"/api/v1/meetings/{room}/participants", json={"peerId": "peer-dave"})

    assert bob.leave(room, "peer-bob").status_code == 204
    assert carol.status(room, "peer-carol").json()["isHost"] is True


def test_creator_leaving_marks_the_creator_inactive(harness, room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    alice.leave(room, "peer-alice")
    detail = harness.container.resolve(MeetingAdmin).meeting_detail(room)
    assert detail["creatorActive"] is False and detail["hostPeerId"] == "peer-bob"


def test_an_emptied_room_survives_a_lone_host_reload(harness, room, alice) -> None:
    alice.join(room, "peer-alice")
    alice.leave(room, "peer-alice")             # the page unloads

    rejoined = alice.join(room, "peer-alice-2")  # and comes back

    assert rejoined.status_code == 200
    assert alice.status(room, "peer-alice-2").json()["isHost"] is True
    assert harness.events.of_type(MeetingClosed) == []


def test_an_emptied_room_is_gone_after_the_grace_period(harness, room, bob) -> None:
    bob.join(room, "peer-bob")
    bob.leave(room, "peer-bob")
    harness.clock.advance(46)
    assert bob.status(room).status_code == 404


def test_without_grace_the_last_participant_leaving_deletes_the_room(registry) -> None:
    harness = Harness(services=["meeting"], fakes={RoomIdRegistry: registry},
                      env={"MEETING_EMPTY_GRACE_SECONDS": "0"})
    alice = MeetingClient(harness, "u-alice", "Alice")
    room = alice.create(title="Standup").json()["roomId"]
    alice.join(room, "peer-alice")
    alice.leave(room, "peer-alice")
    assert alice.status(room).status_code == 404
    assert [e.room_id for e in harness.events.of_type(MeetingClosed)] == [room]


def test_leaving_is_idempotent(room, bob) -> None:
    assert bob.leave(room, "peer-unknown").status_code == 204
    assert bob.leave("99999999999", "peer-bob").status_code == 204


def test_you_cannot_leave_on_behalf_of_someone_else(room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    response = bob.leave(room, "peer-alice")
    assert response.status_code == 403 and _code(response) == "PEER_NOT_OWNED"


# Host controls ------------------------------------------------------------------------
def test_host_removes_a_participant(room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    assert alice.remove(room, "peer-alice", "peer-bob").status_code == 204
    assert alice.status(room, "peer-alice").json()["participantCount"] == 1


def test_only_the_host_removes_participants(room, alice, bob, carol) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    carol.join(room, "peer-carol")
    response = bob.remove(room, "peer-bob", "peer-carol")
    assert response.status_code == 403 and _code(response) == "NOT_HOST"
    response = bob.remove(room, "peer-alice", "peer-carol")      # impersonating the host's peer
    assert response.status_code == 403 and _code(response) == "PEER_NOT_OWNED"


def test_removing_a_missing_participant_is_not_found(room, alice) -> None:
    alice.join(room, "peer-alice")
    response = alice.remove(room, "peer-alice", "peer-ghost")
    assert response.status_code == 404 and _code(response) == "PARTICIPANT_NOT_FOUND"


def test_only_the_host_ends_the_meeting(harness, room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    assert bob.end(room, "peer-bob").status_code == 403
    assert alice.end(room, "peer-alice").status_code == 204
    assert bob.status(room).status_code == 404
    assert harness.events.of_type(MeetingClosed)


# Status and peers ---------------------------------------------------------------------
def test_status_lists_participants_only_for_members(room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    member = alice.status(room, "peer-alice").json()
    assert member["isMember"] is True and member["isHost"] is True
    assert [p["peerId"] for p in member["participants"]] == ["peer-alice"]

    outsider = bob.status(room, "peer-alice").json()        # someone else's peer id
    assert outsider["isMember"] is False and outsider["participants"] == [] and outsider["hostPeerId"] == ""
    assert outsider["participantCount"] == 1 and outsider["title"] == "Standup"


def test_status_accepts_formatted_room_numbers(room, alice) -> None:
    formatted = f"{room[:3]}-{room[3:7]}-{room[7:]}"
    assert alice.status(formatted).json()["roomId"] == room


def test_peers_excludes_the_caller_and_requires_membership(room, alice, bob, carol) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    body = alice.peers(room, "peer-alice").json()
    assert body == {"peerIds": ["peer-bob"], "count": 1}
    response = carol.peers(room, "peer-carol")
    assert response.status_code == 403 and _code(response) == "NOT_A_PARTICIPANT"


# Reactions to other services -----------------------------------------------------------------
def test_deleted_accounts_leave_their_meetings(harness, room, alice, bob) -> None:
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")
    harness.events.publish(UserDeleted(user_id="u-alice"))
    detail = harness.container.resolve(MeetingAdmin).meeting_detail(room)
    assert [p["peerId"] for p in detail["participants"]] == ["peer-bob"]
    assert detail["ownerAccountId"] == "" and detail["hostPeerId"] == "peer-bob"


# Admin contract ------------------------------------------------------------------------
def test_admin_contract(harness, room, alice, bob) -> None:
    admin = harness.container.resolve(MeetingAdmin)
    alice.join(room, "peer-alice")
    bob.join(room, "peer-bob")

    assert [m["roomId"] for m in admin.list_meetings()] == [room]
    assert admin.stats() == {"meetings": 1, "participants": 2, "open": 1, "openParticipants": 2}
    assert [m["roomId"] for m in admin.meetings_of_user("u-bob")] == [room]
    assert admin.meeting_detail("00000000000") is None

    admin.close(room, actor="admin:ops")
    assert harness.events.of_type(MeetingClosed)[-1].room_id == room
    # Closed rooms stay listed (closed) until they expire, and nobody can join them any more.
    closed = admin.meeting_detail(room)
    assert closed["isOpen"] is False and closed["endedAt"]
    assert [m["roomId"] for m in admin.list_meetings(status="closed")] == [room]
    assert admin.list_meetings(status="open") == []
    assert admin.stats()["open"] == 0
    status = alice.status(room, "peer-alice").json()
    assert status["isOpen"] is False and status["endedAt"]
    rejoin = harness.login_as("u-carol", name="Carol").post(f"/api/v1/meetings/{room}/participants",
                                                           json={"peerId": "peer-carol"})
    assert rejoin.status_code == 409 and rejoin.json()["error"]["code"] == "MEETING_ENDED"
    # Everybody leaving does not delete a closed room either.
    alice.leave(room, "peer-alice")
    bob.leave(room, "peer-bob")
    assert admin.meeting_detail(room)["participantCount"] == 0
    admin.delete(room, actor="admin:ops")
    assert admin.meeting_detail(room) is None
    with pytest.raises(MeetingNotFound):
        admin.delete(room, actor="admin:ops")
