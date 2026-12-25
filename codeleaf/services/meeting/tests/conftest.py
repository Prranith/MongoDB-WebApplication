from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from codeleaf.common.errors import Conflict
from codeleaf.app.testing import Harness
from codeleaf.contracts import room_ids
from codeleaf.contracts.room_ids import Reservation, RoomDirectory, RoomIdRegistry, RoomKind


class FakeRoomIdRegistry:
    """Hands out sequential numbers; reservations are single-use tokens."""

    def __init__(self) -> None:
        self.directories: dict[RoomKind, RoomDirectory] = {}
        self.reservations: dict[str, str] = {}
        self._next = 12345678900

    def register_directory(self, kind: RoomKind, directory: RoomDirectory) -> None:
        self.directories[kind] = directory

    def reserve(self, kind: RoomKind) -> Reservation:
        number = self.allocate(kind)
        token = f"tok-{number}"
        self.reservations[number] = token
        return Reservation(room_id=number, display=room_ids.display(number), token=token, kind=kind,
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
def registry() -> FakeRoomIdRegistry:
    return FakeRoomIdRegistry()


@pytest.fixture
def harness(registry: FakeRoomIdRegistry) -> Harness:
    return Harness(services=["meeting"], fakes={RoomIdRegistry: registry})


class MeetingClient:
    """Small helper so tests read as user stories."""

    def __init__(self, harness: Harness, user_id: str, name: str) -> None:
        self.client = harness.login_as(user_id, name=name)
        self.user_id = user_id

    def create(self, **body):
        return self.client.post("/api/v1/meetings", json=body)

    def join(self, room: str, peer: str, name: str = ""):
        return self.client.post(f"/api/v1/meetings/{room}/participants", json={"peerId": peer, "displayName": name})

    def leave(self, room: str, peer: str):
        return self.client.delete(f"/api/v1/meetings/{room}/participants/{peer}")

    def remove(self, room: str, actor: str, target: str):
        return self.client.delete(f"/api/v1/meetings/{room}/participants/{target}", params={"actorPeerId": actor})

    def end(self, room: str, peer: str):
        return self.client.post(f"/api/v1/meetings/{room}/end", json={"peerId": peer})

    def status(self, room: str, peer: str | None = None):
        return self.client.get(f"/api/v1/meetings/{room}", params={"peerId": peer} if peer else None)

    def peers(self, room: str, peer: str):
        return self.client.get(f"/api/v1/meetings/{room}/peers", params={"peerId": peer})

    def event(self, room: str, peer: str, type_: str, payload: dict):
        return self.client.post(f"/api/v1/meetings/{room}/events",
                                json={"peerId": peer, "type": type_, "payload": payload})

    def events(self, room: str, peer: str, **params):
        return self.client.get(f"/api/v1/meetings/{room}/events", params={"peerId": peer, **params})


@pytest.fixture
def alice(harness: Harness) -> MeetingClient:
    return MeetingClient(harness, "u-alice", "Alice")


@pytest.fixture
def bob(harness: Harness) -> MeetingClient:
    return MeetingClient(harness, "u-bob", "Bob")


@pytest.fixture
def carol(harness: Harness) -> MeetingClient:
    return MeetingClient(harness, "u-carol", "Carol")


@pytest.fixture
def room(alice: MeetingClient) -> str:
    """A meeting created by Alice (nobody has joined yet)."""
    response = alice.create(title="Standup")
    assert response.status_code == 201
    return response.json()["roomId"]
