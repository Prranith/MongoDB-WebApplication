"""The classic meeting routes answer in the original shapes over the v1 meeting service."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from codeleaf.app.testing import Harness
from codeleaf.common.errors import Conflict
from codeleaf.contracts import room_ids
from codeleaf.contracts.room_ids import Reservation, RoomDirectory, RoomIdRegistry, RoomKind

SERVICES = ["meeting", "classic_api"]


class FakeRoomIdRegistry:
    def __init__(self) -> None:
        self.directories: dict[RoomKind, RoomDirectory] = {}
        self.reservations: dict[str, str] = {}
        self._next = 12345678900

    def register_directory(self, kind: RoomKind, directory: RoomDirectory) -> None:
        self.directories[kind] = directory

    def reserve(self, kind: RoomKind) -> Reservation:
        number = self.allocate(kind)
        self.reservations[number] = f"tok-{number}"
        return Reservation(room_id=number, display=room_ids.display(number), token=f"tok-{number}", kind=kind,
                           expires_at=datetime.now(timezone.utc) + timedelta(minutes=30))

    def redeem(self, kind: RoomKind, room_id: str, token: str) -> None:
        if self.reservations.get(room_id) != token:
            raise Conflict("Reservation expired")
        del self.reservations[room_id]

    def allocate(self, kind: RoomKind) -> str:
        self._next += 1
        return str(self._next)

    def kind_of(self, room_id: str) -> RoomKind | None:
        directory = self.directories.get(RoomKind.MEETING)
        return RoomKind.MEETING if directory and directory.room_exists(room_id) else None


@pytest.fixture
def harness() -> Harness:
    return Harness(SERVICES, fakes={RoomIdRegistry: FakeRoomIdRegistry()})


def _room(harness: Harness):
    host = harness.login_as("u-host", name="Hana Host")
    guest = harness.login_as("u-guest", name="Gus Guest")
    created = host.post("/api/meeting/create", json={"roomTitle": "Standup", "hostToken": "t"}).json()
    room = created["roomId"]
    assert host.post("/api/meeting/join", json={"roomId": room, "participantName": "Hana", "peerId": "p-host",
                                                "hostToken": "t"}).json()["isHost"] is True
    return host, guest, room


def test_new_id_plain_and_streamed(harness: Harness) -> None:
    client = harness.login_as("u1")
    plain = client.post("/api/meeting/new-id")
    assert plain.status_code == 200
    body = plain.json()
    assert sorted(body) == ["display", "roomId", "status", "token"] and body["status"] == "ok"
    assert client.get("/api/meeting/new-id").status_code == 200

    streamed = client.post("/api/meeting/new-id", headers={"Accept": "application/x-ndjson, application/json"})
    assert streamed.headers["content-type"].startswith("application/x-ndjson")
    lines = [json.loads(line) for line in streamed.text.splitlines() if line]
    assert lines[0]["type"] == "progress" and lines[-1]["type"] == "result"
    assert lines[-1]["httpStatus"] == 200 and lines[-1]["data"]["status"] == "ok"


def test_routes_need_sign_in(harness: Harness) -> None:
    client = harness.anonymous()
    for method, path in [("POST", "/api/meeting/new-id"), ("POST", "/api/meeting/create"),
                         ("POST", "/api/meeting/cleanup")]:
        response = client.request(method, path, json={})
        assert response.status_code == 401
        assert response.json() == {"error": "Sign in to continue", "code": "AUTH_REQUIRED"}


def test_create_with_reservation_and_status(harness: Harness) -> None:
    client = harness.login_as("u1", name="Ada")
    reserved = client.post("/api/meeting/new-id").json()
    created = client.post("/api/meeting/create", json={
        "roomTitle": "Pairing", "preferredRoomId": reserved["display"],
        "preferredRoomIdToken": reserved["token"]})
    assert created.status_code == 200
    body = created.json()
    assert body["roomId"] == reserved["roomId"] and body["roomTitle"] == "Pairing" and body["hostName"] == "Ada"
    assert sorted(body) == ["createdAt", "hostName", "roomId", "roomTitle", "status"]

    status = client.get(f"/api/meeting/status/{body['roomId']}").json()
    assert sorted(status) == ["activeAt", "createdAt", "endedAt", "endedBy", "hostPeerId", "isHost", "isOpen",
                              "mediaMode", "participantCount", "participants", "roomId", "roomTitle", "status"]
    assert status["isOpen"] is True and status["participantCount"] == 0 and status["participants"] == []


def test_join_peers_events_and_errors(harness: Harness) -> None:
    host, guest, room = _room(harness)
    joined = guest.post("/api/meeting/join", json={"roomId": room, "participantName": "  Gus  ", "peerId": "p-g"})
    body = joined.json()
    assert body == {"status": "ok", "roomId": room, "participantName": "Gus", "participantCount": 2,
                    "roomTitle": "Standup", "hostPeerId": "p-host", "isHost": False, "isOpen": True,
                    "mediaMode": "mesh"}

    peers = host.get("/api/meeting/peers", params={"roomId": room, "peerId": "p-host"}).json()
    assert peers == {"status": "ok", "roomId": room, "peerIds": ["p-g"], "count": 1}
    assert host.get("/api/meeting/peers").json() == {"status": "error", "error": "roomId is required"}

    status = host.get(f"/api/meeting/status/{room}", params={"peerId": "p-host"}).json()
    assert status["isHost"] is True and status["hostPeerId"] == "p-host" and status["participantCount"] == 2
    assert [p["peerId"] for p in status["participants"]] == ["p-host", "p-g"] and status["participants"][1]["name"] == "Gus"
    outside = host.get(f"/api/meeting/status/{room}").json()
    assert outside["participants"] == [] and outside["participantCount"] == 2   # the roster is for members only

    chat = guest.post("/api/meeting/event", json={"roomId": room, "peerId": "p-g", "eventType": "chat",
                                                  "payload": {"from": "Gus", "message": "hi", "targetPeerId": None,
                                                              "targetName": "Everyone"}})
    assert chat.json() == {"status": "ok", "roomId": room, "eventType": "chat"}
    reaction = guest.post("/api/meeting/event", json={"roomId": room, "peerId": "p-g", "eventType": "reaction",
                                                      "payload": {"from": "Gus", "emoji": "👍"}})
    assert reaction.status_code == 200
    events = guest.get(f"/api/v1/meetings/{room}/events", params={"peerId": "p-g"}).json()["items"]
    by_type = {e["type"]: e["payload"] for e in events}
    assert by_type["chat"] == {"text": "hi"} and by_type["reaction"] == {"emoji": "\U0001f44d"}

    bad = guest.post("/api/meeting/event", json={"roomId": room, "peerId": "p-g", "eventType": "nope"})
    assert bad.status_code == 400 and bad.json()["error"] == "Unsupported meeting event"
    stranger = harness.login_as("u-x").post("/api/meeting/event", json={
        "roomId": room, "peerId": "p-x", "eventType": "chat", "payload": {"message": "x"}})
    assert stranger.status_code == 403

    dup = harness.login_as("u-3").post("/api/meeting/join", json={"roomId": room, "participantName": "gus",
                                                                  "peerId": "p-3"})
    assert dup.status_code == 400 and dup.json()["status"] == "error"
    missing = guest.post("/api/meeting/join", json={"roomId": "99999999999", "peerId": "p-g"})
    assert missing.status_code == 404 and "not found" in missing.json()["error"]
    assert guest.post("/api/meeting/join", json={}).status_code == 400


def test_remove_leave_and_end(harness: Harness) -> None:
    host, guest, room = _room(harness)
    guest.post("/api/meeting/join", json={"roomId": room, "participantName": "Gus", "peerId": "p-g"})

    denied = guest.post("/api/meeting/remove", json={"roomId": room, "peerId": "p-g", "targetPeerId": "p-host"})
    assert denied.status_code == 403
    assert denied.json() == {"status": "error", "error": "Only the meeting host can remove participants"}
    assert host.post("/api/meeting/remove", json={"roomId": room, "peerId": "p-host",
                                                  "targetPeerId": "p-host"}).status_code == 400
    removed = host.post("/api/meeting/remove", json={"roomId": room, "peerId": "p-host", "targetPeerId": "p-g"})
    assert removed.json() == {"status": "ok", "roomId": room, "removedPeerId": "p-g", "remainingParticipants": 1,
                              "hostPeerId": "p-host"}
    assert host.post("/api/meeting/remove", json={"roomId": room}).status_code == 400

    # The guest rejoins, then leaves.
    guest.post("/api/meeting/join", json={"roomId": room, "participantName": "Gus", "peerId": "p-g2"})
    left = guest.post("/api/meeting/leave", content=json.dumps({"roomId": room, "peerId": "p-g2"}),
                      headers={"Content-Type": "text/plain"})
    assert left.json() == {"status": "ok", "roomId": room, "remainingParticipants": 1, "destroyed": False,
                           "removed": True, "hostPeerId": "p-host", "hostChanged": False}
    again = guest.post("/api/meeting/leave", json={"roomId": room, "peerId": "p-g2"}).json()
    assert again["removed"] is False
    assert guest.post("/api/meeting/leave", json={}).status_code == 400

    assert guest.post("/api/meeting/end", json={"roomId": room, "peerId": "p-g2"}).status_code == 403
    assert host.post("/api/meeting/end", json={"roomId": room}).status_code == 400
    ended = host.post("/api/meeting/end", json={"roomId": room, "peerId": "p-host"}).json()
    assert ended["status"] == "ok" and ended["isOpen"] is False and ended["endedBy"] == "Hana"

    after = host.get(f"/api/meeting/status/{room}", params={"peerId": "p-host"})
    assert after.status_code == 404 and "not found" in after.json()["error"]
    gone = host.post("/api/meeting/leave", json={"roomId": room, "peerId": "p-host"}).json()
    assert gone == {"status": "ok", "roomId": room, "destroyed": False, "reason": "not_found"}


def test_cleanup(harness: Harness) -> None:
    assert harness.login_as("u1").post("/api/meeting/cleanup", json={}).json() == {"status": "ok", "purged": 0}


def test_operator_closed_room_reports_closed_and_refuses_joins(harness: Harness) -> None:
    from codeleaf.contracts.meeting import MeetingAdmin

    host, guest, room = _room(harness)
    harness.container.resolve(MeetingAdmin).close(room, actor="admin:ops")

    status = host.get(f"/api/meeting/status/{room}", params={"peerId": "p-host"}).json()
    assert status["isOpen"] is False and status["endedAt"] and status["endedBy"] == ""
    joined = guest.post("/api/meeting/join", json={"roomId": room, "participantName": "Gus", "peerId": "p-g"})
    assert joined.status_code == 400
    assert joined.json() == {"status": "error", "error": "Meeting ended by the host", "code": "MEETING_ENDED"}
