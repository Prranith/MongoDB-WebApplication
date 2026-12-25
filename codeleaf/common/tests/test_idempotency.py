from __future__ import annotations

from datetime import timedelta

import mongomock
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.http.idempotency import (
    Claim,
    ClaimState,
    IdempotencyMiddleware,
    MemoryIdempotencyStore,
    MongoIdempotencyStore,
    StoredResponse,
)

RESPONSE = StoredResponse(201, [("content-type", "application/json")], b'{"ok":true}')


def _mongo_store(clock: FrozenClock | None = None) -> MongoIdempotencyStore:
    return MongoIdempotencyStore(mongomock.MongoClient(tz_aware=True).db.keys, clock or FrozenClock())


@pytest.fixture(params=["memory", "mongo"])
def store(request):
    return MemoryIdempotencyStore() if request.param == "memory" else _mongo_store()


def test_claim_states(store) -> None:
    assert store.claim("k", "fp1") == Claim(ClaimState.CLAIMED)
    assert store.claim("k", "fp1") == Claim(ClaimState.PENDING)
    assert store.claim("k", "fp2") == Claim(ClaimState.MISMATCH)

    store.complete("k", RESPONSE)

    claim = store.claim("k", "fp1")
    assert claim.state is ClaimState.DONE and claim.stored == RESPONSE
    assert store.claim("k", "fp2").state is ClaimState.MISMATCH


def test_release_frees_a_pending_key(store) -> None:
    store.claim("k", "fp1")
    store.release("k")
    assert store.claim("k", "fp2").state is ClaimState.CLAIMED


def test_mongo_store_keeps_plain_string_states_and_reclaims_abandoned_keys() -> None:
    clock = FrozenClock()
    store = _mongo_store(clock)
    store.claim("k", "fp")
    assert store._collection.find_one({"_id": "k"})["state"] == "pending"

    clock.advance(timedelta(minutes=5).total_seconds())

    assert store.claim("k", "fp").state is ClaimState.CLAIMED


def _scope(*, cookie: str | None = None, client_ip: str | None = None) -> dict:
    headers = [(b"cookie", cookie.encode())] if cookie else []
    state = {"client_ip": client_ip} if client_ip else {}
    return {"type": "http", "method": "POST", "path": "/api/v1/x", "headers": headers,
            "client": ("10.0.0.1", 1234), "state": state}


def test_key_scope_prefers_session_then_trusted_ip() -> None:
    middleware = IdempotencyMiddleware(lambda *a: None, store=MemoryIdempotencyStore())

    with_session = middleware._scope_of(_scope(cookie="a=1; codeleaf_session=tok; b=2", client_ip="1.1.1.1"))
    forwarded = middleware._scope_of(_scope(client_ip="1.1.1.1"))
    socket_only = middleware._scope_of(_scope())

    assert with_session.startswith("session:") and "tok" not in with_session
    assert forwarded == "ip:1.1.1.1"
    assert socket_only == "ip:10.0.0.1"
    first, second = (middleware._key_for(_scope(client_ip=ip), "k") for ip in ("1.1.1.1", "2.2.2.2"))
    assert first != second
