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


def _concurrent_duplicates(path: str) -> list[tuple[int, str]]:
    """Two identical writes with one Idempotency-Key, sent at the same time."""
    import asyncio

    import httpx
    from fastapi import FastAPI

    from codeleaf.common.http.idempotency import IdempotencyMiddleware, MemoryIdempotencyStore

    app = FastAPI()
    calls = {"n": 0}

    @app.post(path)
    async def slow() -> dict:
        calls["n"] += 1
        await asyncio.sleep(0.3)
        return {"run": calls["n"]}

    app.add_middleware(IdempotencyMiddleware, store=MemoryIdempotencyStore())

    async def both() -> list[httpx.Response]:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as client:
            send = lambda: client.post(path, headers={"Idempotency-Key": "k1"}, json={})  # noqa: E731
            return list(await asyncio.gather(send(), send()))

    return [(r.status_code, r.text) for r in asyncio.run(both())]


def test_classic_duplicate_waits_for_the_first_copy_and_gets_its_answer() -> None:
    first, second = _concurrent_duplicates("/api/exam/new-room-id")
    assert first == second == (200, '{"run":1}')


def test_v1_duplicate_still_answers_409_in_progress() -> None:
    statuses = sorted(status for status, _ in _concurrent_duplicates("/api/v1/room-ids"))
    assert statuses == [200, 409]
