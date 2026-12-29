from __future__ import annotations

import json
from datetime import timedelta

import mongomock
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.errors import Conflict, ServiceUnavailable, ValidationFailed
from codeleaf.app.testing import Harness
from codeleaf.contracts.room_ids import RoomIdRegistry, RoomKind, is_valid
from codeleaf.services.room_registry.application.service import RoomRegistryService
from codeleaf.services.room_registry.domain.model import SecureRoomNumbers
from codeleaf.services.room_registry.infrastructure.mongo_holds import MongoHoldStore


class SequenceNumbers:
    """Deterministic number source: yields the loaded numbers, repeating the last."""

    def __init__(self, *numbers: str) -> None:
        self._numbers: list[str] = []
        self.load(*numbers)

    def load(self, *numbers: str) -> None:
        self._numbers = list(numbers)

    def next(self) -> str:
        return self._numbers.pop(0) if len(self._numbers) > 1 else self._numbers[0]


class SetDirectory:
    def __init__(self, *rooms: str) -> None:
        self.rooms = set(rooms)

    def room_exists(self, room_id: str) -> bool:
        return room_id in self.rooms


class BrokenDirectory:
    """Fails ``failures`` times (default: always), then knows no rooms."""

    def __init__(self, failures: int = 10_000) -> None:
        self.failures = failures
        self.calls = 0

    def room_exists(self, room_id: str) -> bool:
        self.calls += 1
        if self.calls <= self.failures:
            raise RuntimeError("database down")
        return False


def make_service(*numbers: str, attempts: int = 500) -> tuple[RoomRegistryService, FrozenClock, SequenceNumbers]:
    clock = FrozenClock()
    source = SequenceNumbers(*numbers)
    db = mongomock.MongoClient(tz_aware=True)["codeleaf_room_registry"]
    service = RoomRegistryService(MongoHoldStore(db), source, clock,
                                  reservation_ttl=timedelta(minutes=30), max_attempts=attempts)
    return service, clock, source


# Domain / use cases -----------------------------------------------------
def test_generated_numbers_are_eleven_digits_without_a_leading_zero() -> None:
    numbers = SecureRoomNumbers()
    for _ in range(200):
        value = numbers.next()
        assert len(value) == 11 and value[0] != "0" and is_valid(value)


def test_reservation_skips_numbers_owned_by_rooms_or_held_by_other_forms() -> None:
    service, _, source = make_service("11111111111", "22222222222", "33333333333")
    service.register_directory(RoomKind.MEETING, SetDirectory("11111111111"))
    first = service.reserve(RoomKind.EXAM)
    assert first.room_id == "22222222222"

    source.load("22222222222", "33333333333")  # the held number must be skipped
    second = service.reserve(RoomKind.MEETING)
    assert second.room_id == "33333333333"
    assert second.display == "333 3333 3333"


def test_reservation_gives_up_instead_of_looping_forever() -> None:
    service, _, _ = make_service("11111111111", attempts=5)
    service.register_directory(RoomKind.EXAM, SetDirectory("11111111111"))
    with pytest.raises(ServiceUnavailable):
        service.reserve(RoomKind.EXAM)


def test_a_failing_directory_never_lets_a_number_be_handed_out() -> None:
    service, _, _ = make_service("11111111111", attempts=3)
    service.register_directory(RoomKind.EXAM, BrokenDirectory())
    with pytest.raises(ServiceUnavailable):
        service.allocate(RoomKind.EXAM)
    assert service.kind_of("11111111111") is None


def test_an_outage_answers_at_once_instead_of_trying_every_number() -> None:
    service, _, _ = make_service("11111111111", attempts=500)
    broken = BrokenDirectory()
    service.register_directory(RoomKind.EXAM, broken)
    with pytest.raises(ServiceUnavailable):
        service.reserve(RoomKind.EXAM)
    assert broken.calls == 2


def test_one_failed_lookup_is_asked_again() -> None:
    service, _, _ = make_service("11111111111")
    service.register_directory(RoomKind.EXAM, BrokenDirectory(failures=1))
    assert service.reserve(RoomKind.EXAM).room_id == "11111111111"


def test_redeem_consumes_the_reservation_once() -> None:
    service, _, _ = make_service("12345678901")
    reservation = service.reserve(RoomKind.EXAM)
    service.redeem(RoomKind.EXAM, "123 4567 8901", reservation.token)
    with pytest.raises(Conflict):
        service.redeem(RoomKind.EXAM, reservation.room_id, reservation.token)


@pytest.mark.parametrize("kind, token_suffix", [(RoomKind.MEETING, ""), (RoomKind.EXAM, "x")])
def test_redeem_requires_the_same_kind_and_token(kind: RoomKind, token_suffix: str) -> None:
    service, _, _ = make_service("12345678901")
    reservation = service.reserve(RoomKind.EXAM)
    with pytest.raises(Conflict) as error:
        service.redeem(kind, reservation.room_id, reservation.token + token_suffix)
    assert error.value.code == "RESERVATION_INVALID"
    service.redeem(RoomKind.EXAM, reservation.room_id, reservation.token)  # still redeemable


def test_redeem_rejects_expired_reservations_and_the_number_becomes_free() -> None:
    service, clock, _ = make_service("12345678901")
    reservation = service.reserve(RoomKind.EXAM)
    clock.advance(31 * 60)
    with pytest.raises(Conflict):
        service.redeem(RoomKind.EXAM, reservation.room_id, reservation.token)
    again = service.reserve(RoomKind.MEETING)  # expired hold not yet swept by TTL
    assert again.room_id == "12345678901"


def test_redeem_validates_its_input() -> None:
    service, _, _ = make_service("12345678901")
    with pytest.raises(ValidationFailed):
        service.redeem(RoomKind.EXAM, "01234", "token")
    with pytest.raises(ValidationFailed):
        service.redeem(RoomKind.EXAM, "12345678901", "")


def test_allocate_skips_held_and_owned_numbers() -> None:
    service, _, source = make_service("11111111111", "22222222222", "33333333333")
    service.register_directory(RoomKind.EXAM, SetDirectory("22222222222"))
    service.reserve(RoomKind.EXAM)  # holds 11111111111
    source.load("11111111111", "22222222222", "33333333333")
    assert service.allocate(RoomKind.MEETING) == "33333333333"


def test_kind_of_asks_directories_and_ignores_reservations() -> None:
    service, _, _ = make_service("99999999999")
    service.register_directory(RoomKind.EXAM, SetDirectory("12345678901"))
    service.register_directory(RoomKind.MEETING, SetDirectory("10987654321"))
    service.reserve(RoomKind.EXAM)
    assert service.kind_of("123-4567-8901") is RoomKind.EXAM
    assert service.kind_of("10987654321") is RoomKind.MEETING
    assert service.kind_of("99999999999") is None
    assert service.kind_of("junk") is None


# HTTP API ------------------------------------------------------------------
@pytest.fixture
def harness() -> Harness:
    return Harness(services=["room_registry"])


def test_reserve_endpoint_requires_sign_in(harness: Harness) -> None:
    response = harness.anonymous().post("/api/v1/room-ids", json={"kind": "exam"})
    assert response.status_code == 401


def test_reserve_endpoint_returns_a_redeemable_reservation(harness: Harness) -> None:
    client = harness.login_as("u1")
    response = client.post("/api/v1/room-ids", json={"kind": "meeting"})

    assert response.status_code == 201
    body = response.json()
    assert set(body) == {"roomId", "display", "token", "kind", "expiresAt"}
    assert is_valid(body["roomId"]) and body["kind"] == "meeting" and body["expiresAt"].endswith("Z")
    harness.container.resolve(RoomIdRegistry).redeem(RoomKind.MEETING, body["roomId"], body["token"])


def test_reserve_endpoint_rejects_unknown_kinds(harness: Harness) -> None:
    response = harness.login_as("u1").post("/api/v1/room-ids", json={"kind": "party"})
    assert response.status_code == 422


def test_reserve_endpoint_streams_progress_then_the_reservation(harness: Harness) -> None:
    client = harness.login_as("u1")
    response = client.post("/api/v1/room-ids", json={"kind": "exam"},
                           headers={"Accept": "application/x-ndjson"})
    lines = [json.loads(line) for line in response.text.splitlines() if line]

    assert lines[0]["type"] == "progress"
    assert lines[-1]["type"] == "result" and lines[-1]["status"] == 201
    assert is_valid(lines[-1]["body"]["roomId"])


def test_lookup_endpoint_reports_the_owner_kind_for_any_spelling(harness: Harness) -> None:
    harness.container.resolve(RoomIdRegistry).register_directory(RoomKind.EXAM, SetDirectory("12345678901"))
    client = harness.anonymous()

    body = client.get("/api/v1/room-ids/123 4567 8901").json()
    assert body == {"roomId": "12345678901", "display": "123 4567 8901", "kind": "exam"}
    assert client.get("/api/v1/room-ids/109-8765-4321").json()["kind"] is None
    junk = client.get("/api/v1/room-ids/hello")
    assert junk.status_code == 422 and junk.json()["error"]["code"] == "VALIDATION_FAILED"


def test_reservations_are_rate_limited() -> None:
    harness = Harness(services=["room_registry"], settings={"rate_limits_enabled": True})
    client = harness.login_as("u1")
    statuses = [client.post("/api/v1/room-ids", json={"kind": "exam"}).status_code for _ in range(11)]
    assert statuses.count(201) == 10 and statuses[-1] == 429
