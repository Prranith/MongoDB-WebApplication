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


@pytest.mark.parametrize("broken", ["claim", "complete"])
def test_a_failing_store_never_fails_the_write(broken: str) -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from pymongo.errors import OperationFailure

    class Broken(MemoryIdempotencyStore):
        pass

    def full(*_args: object) -> None:
        raise OperationFailure("you are over your space quota")

    setattr(Broken, broken, full)
    app = FastAPI()
    runs: list[int] = []

    @app.post("/api/v1/answers")
    def save() -> dict:
        runs.append(1)
        return {"saved": True}

    app.add_middleware(IdempotencyMiddleware, store=Broken())
    reply = TestClient(app).post("/api/v1/answers", headers={"Idempotency-Key": "k"}, json={})
    assert (reply.status_code, reply.json(), len(runs)) == (200, {"saved": True}, 1)


def _two_copies(store, path: str = "/api/exam/new-room-id", *, work: float = 0.3) -> tuple[list[tuple[int, str]], int]:
    """A write and its duplicate shortly after, over ``store``: (their answers, how often the work ran)."""
    import asyncio

    import httpx
    from fastapi import FastAPI

    app = FastAPI()
    runs: list[int] = []

    @app.post(path)
    async def slow() -> dict:
        runs.append(1)
        await asyncio.sleep(work)
        return {"run": len(runs)}

    app.add_middleware(IdempotencyMiddleware, store=store)

    async def both() -> list[httpx.Response]:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as client:
            async def send(after: float) -> httpx.Response:
                await asyncio.sleep(after)
                return await client.post(path, headers={"Idempotency-Key": "k1"}, json={})
            return list(await asyncio.gather(send(0), send(0.05)))

    return [(r.status_code, r.text) for r in asyncio.run(both())], len(runs)


def test_a_waiting_duplicate_survives_a_failed_look_and_never_runs_the_work_again() -> None:
    from pymongo.errors import AutoReconnect

    class Flaky(MemoryIdempotencyStore):
        claims = 0

        def claim(self, key: str, fingerprint: str) -> Claim:
            self.claims += 1
            if self.claims == 3:   # the duplicate's first look while it waits
                raise AutoReconnect("primary stepped down")
            return super().claim(key, fingerprint)

    answers, runs = _two_copies(Flaky())
    assert answers == [(200, '{"run":1}')] * 2 and runs == 1


def test_store_calls_run_off_the_event_loop() -> None:
    import threading

    threads = set()

    class Watched(MemoryIdempotencyStore):
        def claim(self, key: str, fingerprint: str) -> Claim:
            threads.add(threading.current_thread())
            return super().claim(key, fingerprint)

        def complete(self, key: str, response: StoredResponse) -> None:
            threads.add(threading.current_thread())
            super().complete(key, response)

    _two_copies(Watched())
    assert threads and threading.current_thread() not in threads


def test_writes_do_not_wait_for_a_store_known_to_be_out_of_reach() -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from pymongo.errors import ServerSelectionTimeoutError

    from codeleaf.common.persistence.mongo import Outage

    outage, claims = Outage(FrozenClock()), []

    class Down(MemoryIdempotencyStore):
        def claim(self, key: str, fingerprint: str) -> Claim:
            claims.append(key)
            with outage.watch():
                raise ServerSelectionTimeoutError("no servers")

    app = FastAPI()
    app.post("/api/v1/answers")(lambda: {"saved": True})
    app.add_middleware(IdempotencyMiddleware, store=Down(), outage=outage)
    client = TestClient(app)
    statuses = [client.post("/api/v1/answers", headers={"Idempotency-Key": f"k{i}"}).status_code for i in range(4)]
    assert statuses == [200] * 4 and len(claims) == 1


def test_the_ttl_index_comes_with_the_first_claim() -> None:
    store = _mongo_store()
    assert not store._collection.index_information()
    store.claim("k", "fp")
    assert "expireAt_ttl" in store._collection.index_information()


def test_a_rate_limit_refusal_is_not_replayed_after_the_wait() -> None:
    from fastapi import FastAPI
    from fastapi.responses import JSONResponse
    from fastapi.testclient import TestClient

    app = FastAPI()
    statuses = iter((429, 200))

    @app.post("/api/v1/answers")
    def save() -> JSONResponse:
        return JSONResponse({}, status_code=next(statuses))

    app.add_middleware(IdempotencyMiddleware, store=MemoryIdempotencyStore())
    client = TestClient(app)
    assert [client.post("/api/v1/answers", headers={"Idempotency-Key": "k"}).status_code for _ in range(2)] == [429, 200]
