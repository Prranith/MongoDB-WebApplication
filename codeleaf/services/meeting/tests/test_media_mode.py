"""Large meetings move to the media server, and only members get in there."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json

import httpx
import pytest

from codeleaf.app.testing import Harness
from codeleaf.common.clock import SystemClock
from codeleaf.contracts.room_ids import RoomIdRegistry
from codeleaf.services.meeting.infrastructure import livekit
from codeleaf.services.meeting.infrastructure.livekit import LiveKitServer
from codeleaf.services.meeting.tests.conftest import MeetingClient

SECRET = "test-livekit-secret"
ENV = {"LIVEKIT_URL": "wss://media.example", "LIVEKIT_API_KEY": "key", "LIVEKIT_API_SECRET": SECRET,
       "MEETING_SFU_FROM": "4", "MEETING_MESH_AT": "2"}


@pytest.fixture
def admin_calls(monkeypatch) -> list[tuple[str, dict]]:
    """What the backend asks of the media server, instead of the network."""
    calls: list[tuple[str, dict]] = []

    def answer(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path.rsplit("/", 1)[-1], json.loads(request.content)))
        assert request.url.scheme == "https"
        return httpx.Response(200, json={})

    real = httpx.Client
    monkeypatch.setattr(livekit.httpx, "Client", lambda **kw: real(transport=httpx.MockTransport(answer)))
    return calls


@pytest.fixture
def large(registry, admin_calls) -> Harness:
    return Harness(services=["meeting"], env=ENV, fakes={RoomIdRegistry: registry})


def people(harness: Harness, count: int) -> list[MeetingClient]:
    return [MeetingClient(harness, f"u-{n}", f"Person {n}") for n in range(count)]


def joined(harness: Harness, count: int) -> tuple[str, list[MeetingClient], list[str]]:
    members = people(harness, count)
    room = members[0].create(title="Class").json()["roomId"]
    modes = [member.join(room, f"peer-{n}").json()["mediaMode"] for n, member in enumerate(members)]
    return room, members, modes


def session(member: MeetingClient, room: str, peer: str):
    return member.client.post(f"/api/v1/meetings/{room}/media-session", json={"peerId": peer})


def claims(token: str) -> dict:
    head, body, signature = token.split(".")
    expected = hmac.new(SECRET.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
    assert base64.urlsafe_b64encode(expected).rstrip(b"=").decode() == signature
    return json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))


def test_the_mode_follows_the_number_of_people_with_a_gap_between_the_limits(large):
    room, members, modes = joined(large, 4)
    assert modes == ["mesh", "mesh", "mesh", "sfu"]
    assert members[0].status(room, "peer-0").json()["mediaMode"] == "sfu"
    members[3].leave(room, "peer-3")
    assert members[0].status(room, "peer-0").json()["mediaMode"] == "sfu"
    members[2].leave(room, "peer-2")
    assert members[0].status(room, "peer-0").json()["mediaMode"] == "mesh"


def test_browsers_that_went_silent_do_not_count(large):
    room, members, _ = joined(large, 4)
    large.clock.advance(seconds=120)
    assert members[0].join(room, "peer-0").json()["mediaMode"] == "mesh"


def test_without_a_media_server_every_meeting_stays_direct(harness):
    room, members, modes = joined(harness, 9)
    assert set(modes) == {"mesh"}
    assert session(members[0], room, "peer-0").json()["error"]["code"] == "MEDIA_SERVER_NOT_IN_USE"


def test_a_member_gets_a_short_token_that_names_nobody(large):
    room, members, _ = joined(large, 4)
    response = session(members[1], room, "peer-1")
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json()["url"] == "wss://media.example"
    content = claims(response.json()["token"])
    assert content["sub"] == "peer-1" and content["iss"] == "key"
    assert content["exp"] - content["nbf"] <= 300
    assert content["video"]["canUpdateOwnMetadata"] is False and "roomAdmin" not in content["video"]
    assert room not in json.dumps(content) and "Person" not in json.dumps(content) and "u-1" not in json.dumps(content)


def test_only_members_and_only_as_themselves(large):
    room, members, _ = joined(large, 4)
    stranger = MeetingClient(large, "u-x", "Stranger")
    assert session(stranger, room, "peer-x").status_code == 403
    assert session(stranger, room, "peer-1").status_code == 403
    assert session(members[2], room, "peer-1").status_code == 403


def test_small_meetings_get_no_token(large):
    room, members, _ = joined(large, 2)
    assert session(members[0], room, "peer-0").status_code == 409


def test_removing_someone_and_ending_reach_the_media_server(large, admin_calls):
    room, members, _ = joined(large, 4)
    name = claims(session(members[0], room, "peer-0").json()["token"])["video"]["room"]
    assert members[0].remove(room, "peer-0", "peer-3").status_code == 204
    assert admin_calls == [("RemoveParticipant", {"room": name, "identity": "peer-3"})]
    assert session(members[3], room, "peer-3").status_code == 403
    assert members[0].end(room, "peer-0").status_code == 204
    assert admin_calls[-1] == ("DeleteRoom", {"room": name})


def test_an_unreachable_media_server_does_not_stop_a_removal():
    def refuse(request):
        raise httpx.ConnectError("down")

    server = LiveKitServer(url="wss://media.example", api_key="k", api_secret="s", clock=SystemClock(),
                           transport=httpx.MockTransport(refuse))
    server.remove("123", "peer-1")
    server.close("123")


def test_whoever_leaves_is_also_put_out_of_the_media_server(large, admin_calls):
    room, members, _ = joined(large, 4)
    members[3].leave(room, "peer-3")
    assert [(method, body.get("identity")) for method, body in admin_calls] == [("RemoveParticipant", "peer-3")]


def test_an_older_window_that_is_replaced_loses_the_media_server(large, admin_calls):
    room, members, _ = joined(large, 4)
    large.clock.advance(seconds=61)
    assert members[3].join(room, "peer-3b").status_code == 200
    assert [(method, body.get("identity")) for method, body in admin_calls] == [("RemoveParticipant", "peer-3")]


def test_nobody_can_join_as_somebody_else(large):
    room, members, _ = joined(large, 4)
    members[3].leave(room, "peer-3")
    response = members[3].join(room, "peer-0")
    assert response.status_code == 403 and response.json()["error"]["code"] == "PEER_NOT_OWNED"
    assert members[0].status(room, "peer-0").json()["isHost"] is True
