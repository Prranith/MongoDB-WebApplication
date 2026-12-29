"""Idempotent writes via the ``Idempotency-Key`` header.

A client that retries a POST/PUT/PATCH/DELETE with the same key gets the first
response replayed (``Idempotent-Replayed: true``) instead of the write running
twice. Outcomes:

* same key + same body, first request finished  -> stored response replayed
* same key, first request still running         -> 409 IDEMPOTENCY_IN_PROGRESS
* same key + different body                     -> 422 IDEMPOTENCY_KEY_REUSED

Keys are scoped to the caller's session cookie (or trusted IP) plus method
and path. Server errors, streamed responses, large bodies and responses that
set a cookie are not stored, so they can be retried for real. When the store
itself fails (cluster down or full) the write runs without this protection:
losing a student's answer is worse than running a retry twice. Store calls run
off the event loop, so a slow cluster never holds up other requests.

The store is a Strategy (:class:`MemoryIdempotencyStore`,
:class:`MongoIdempotencyStore`) returning a typed :class:`Claim`; the
middleware dispatches on its :class:`ClaimState` through a handler table.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta
from enum import Enum
from typing import Protocol

from pymongo.collection import Collection
from pymongo.errors import DuplicateKeyError, PyMongoError
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from codeleaf.common.clock import Clock, SystemClock, as_utc
from codeleaf.common.config import DEFAULT_SESSION_COOKIE
from codeleaf.common.http.envelope import error_body_for, is_classic_api, send_json
from codeleaf.common.ids import sha256_hex
from codeleaf.common.logging import get_logger
from codeleaf.common.persistence.mongo import LazyIndexes, Outage
from codeleaf.common.security import client_ip_of, session_token_of

log = get_logger(__name__)

_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
MAX_STORED_BYTES = 512 * 1024
PENDING_TTL = timedelta(seconds=120)
DONE_TTL = timedelta(hours=24)


@dataclass
class StoredResponse:
    status: int
    headers: list[tuple[str, str]]
    body: bytes


class ClaimState(str, Enum):
    CLAIMED = "claimed"    # this request owns the key: run it
    DONE = "done"          # the first request finished: replay its response
    PENDING = "pending"    # the first request is still running
    MISMATCH = "mismatch"  # the key was used with a different body


@dataclass(frozen=True)
class Claim:
    state: ClaimState
    stored: StoredResponse | None = None


class IdempotencyStore(Protocol):
    def claim(self, key: str, fingerprint: str) -> Claim:
        """Claim ``key`` for a request whose body hashes to ``fingerprint``."""

    def complete(self, key: str, response: StoredResponse) -> None: ...

    def release(self, key: str) -> None: ...


class MemoryIdempotencyStore:
    def __init__(self) -> None:
        self._items: dict[str, tuple[ClaimState, str, StoredResponse | None]] = {}
        self._lock = threading.Lock()

    def claim(self, key: str, fingerprint: str) -> Claim:
        with self._lock:
            item = self._items.get(key)
            if item is None:
                self._items[key] = (ClaimState.PENDING, fingerprint, None)
                return Claim(ClaimState.CLAIMED)
            state, stored_fp, response = item
            if stored_fp != fingerprint:
                return Claim(ClaimState.MISMATCH)
            return Claim(state, response)

    def complete(self, key: str, response: StoredResponse) -> None:
        with self._lock:
            _, fingerprint, _ = self._items[key]
            self._items[key] = (ClaimState.DONE, fingerprint, response)

    def release(self, key: str) -> None:
        with self._lock:
            self._items.pop(key, None)


class MongoIdempotencyStore:
    def __init__(self, collection: Collection, clock: Clock | None = None, *, outage: Outage | None = None) -> None:
        self._collection = collection
        self._clock = clock or SystemClock()
        self._outage = outage or Outage(self._clock)
        self._indexes = LazyIndexes(collection, ttl=True)

    def claim(self, key: str, fingerprint: str) -> Claim:
        with self._outage.watch():
            self._indexes.ensure()
            return self._claim(key, fingerprint)

    def _claim(self, key: str, fingerprint: str) -> Claim:
        now = self._clock.now()
        try:
            self._collection.insert_one({"_id": key, "state": ClaimState.PENDING.value, "fp": fingerprint,
                                         "expireAt": now + PENDING_TTL})
            return Claim(ClaimState.CLAIMED)
        except DuplicateKeyError:
            pass
        doc = self._collection.find_one({"_id": key})
        if doc is None:  # expired between insert and read
            return self._claim(key, fingerprint)
        if doc.get("fp") != fingerprint:
            return Claim(ClaimState.MISMATCH)
        if doc.get("state") == ClaimState.DONE.value:
            return Claim(ClaimState.DONE,
                         StoredResponse(doc["status"], [tuple(h) for h in doc["headers"]], bytes(doc["body"])))
        if doc.get("expireAt") and as_utc(doc["expireAt"]) < now:  # abandoned claim
            self._collection.delete_one({"_id": key, "state": ClaimState.PENDING.value})
            return self._claim(key, fingerprint)
        return Claim(ClaimState.PENDING)

    def complete(self, key: str, response: StoredResponse) -> None:
        with self._outage.watch():
            self._collection.update_one({"_id": key}, {"$set": {
                "state": ClaimState.DONE.value, "status": response.status,
                "headers": [list(h) for h in response.headers], "body": response.body,
                "expireAt": self._clock.now() + DONE_TTL}})

    def release(self, key: str) -> None:
        with self._outage.watch():
            self._collection.delete_one({"_id": key, "state": ClaimState.PENDING.value})


async def _in_progress(send: Send, _: StoredResponse | None, path: str) -> None:
    await send_json(send, 409, error_body_for(path, "IDEMPOTENCY_IN_PROGRESS", "This request is still being processed"),
                    extra_headers=[(b"retry-after", b"1")])


async def _key_reused(send: Send, _: StoredResponse | None, path: str) -> None:
    await send_json(send, 422, error_body_for(path, "IDEMPOTENCY_KEY_REUSED",
                                              "This Idempotency-Key was already used with a different request"))


#: How long a concurrent classic duplicate waits for the first copy, and how often it looks.
CLASSIC_WAIT_SECONDS = 15.0
CLASSIC_POLL_SECONDS = 0.1


class IdempotencyMiddleware:
    """``outage`` is the one the store reports to: while its cluster is out of reach, writes do not wait for it."""

    _REPLAY_HEADERS = {"content-type", "location"}

    def __init__(self, app: ASGIApp, *, store: IdempotencyStore,
                 session_cookie: str = DEFAULT_SESSION_COOKIE, outage: Outage | None = None) -> None:
        self.app = app
        self.store = store
        self.outage = outage or Outage()
        self.session_cookie = session_cookie
        #: What to answer instead of running the request, per claim outcome (CLAIMED runs it).
        self._answers: dict[ClaimState, Callable[[Send, StoredResponse | None, str], Awaitable[None]]] = {
            ClaimState.DONE: _replay, ClaimState.PENDING: _in_progress, ClaimState.MISMATCH: _key_reused}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] not in _METHODS or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        client_key = headers.get("idempotency-key", "").strip()
        if not client_key or len(client_key) > 200 or self.outage.skip():
            await self.app(scope, receive, send)
            return

        body, receive = await _buffer_body(receive)
        key = self._key_for(scope, client_key)
        try:
            claim = await run_in_threadpool(self.store.claim, key, sha256_hex(body))
        except PyMongoError as exc:
            log.warning("idempotency_store_failed", step="claim", error=str(exc)[:200])
            await self.app(scope, receive, send)
            return
        if claim.state is ClaimState.PENDING and is_classic_api(scope["path"]):
            claim = await self._wait_for_first_copy(key, sha256_hex(body))
        answer = self._answers.get(claim.state)
        if answer is not None and (claim.state is not ClaimState.DONE or claim.stored is not None):
            await answer(send, claim.stored, scope["path"])
            return

        recorder = _ResponseRecorder(send)
        try:
            await self.app(scope, receive, recorder)
        except Exception:
            await self._settle(key, None)
            raise
        await self._settle(key, recorder.storable_response(self._REPLAY_HEADERS))

    async def _settle(self, key: str, stored: StoredResponse | None) -> None:
        """Keep the response for replays, or free the key. The client already has its answer, so a failure is only logged."""
        try:
            if stored is not None:
                await run_in_threadpool(self.store.complete, key, stored)
            else:
                await run_in_threadpool(self.store.release, key)
        except PyMongoError as exc:
            log.warning("idempotency_store_failed", step="settle", error=str(exc)[:200])

    async def _wait_for_first_copy(self, key: str, fingerprint: str) -> Claim:
        """The classic API answered a concurrent duplicate like the first copy instead of 409.

        Waits (briefly) until the first copy is stored (replayed) or released
        (this copy then runs); still pending after the wait -> 409 as usual.
        A look that fails tells nothing, so the first copy still counts as running.
        """
        deadline = asyncio.get_running_loop().time() + CLASSIC_WAIT_SECONDS
        while asyncio.get_running_loop().time() < deadline:
            await asyncio.sleep(CLASSIC_POLL_SECONDS)
            try:
                claim = await run_in_threadpool(self.store.claim, key, fingerprint)
            except PyMongoError as exc:
                log.warning("idempotency_store_failed", step="wait", error=str(exc)[:200])
                continue
            if claim.state is not ClaimState.PENDING:
                return claim
        return Claim(ClaimState.PENDING)

    def _key_for(self, scope: Scope, client_key: str) -> str:
        return sha256_hex("|".join([self._scope_of(scope), scope["method"], scope["path"], client_key]))

    def _scope_of(self, scope: Scope) -> str:
        """Whose key this is: the session (hashed) if there is one, else the trusted client IP."""
        token = session_token_of(scope, self.session_cookie)
        if token:
            return "session:" + sha256_hex(token)
        return "ip:" + client_ip_of(scope)


class _ResponseRecorder:
    """Forwards the response to the client while keeping a copy that may be stored for replay.

    Streamed responses, responses that set a cookie and bodies over
    :data:`MAX_STORED_BYTES` are forwarded but not kept.
    """

    def __init__(self, send: Send) -> None:
        self._send = send
        self._status = 500
        self._headers: list[tuple[str, str]] = []
        self._body = bytearray()
        self._storable = True

    async def __call__(self, message: Message) -> None:
        if message["type"] == "http.response.start":
            self._status = message["status"]
            self._headers = [(k.decode().lower(), v.decode()) for k, v in message.get("headers", [])]
            names = {k for k, _ in self._headers}
            content_type = dict(self._headers).get("content-type", "")
            if "set-cookie" in names or "ndjson" in content_type or "event-stream" in content_type:
                self._storable = False
        elif message["type"] == "http.response.body" and self._storable:
            self._body.extend(message.get("body", b""))
            if len(self._body) > MAX_STORED_BYTES:
                self._storable = False
                self._body = bytearray()
        await self._send(message)

    def storable_response(self, replay_headers: set[str]) -> StoredResponse | None:
        """The response to keep for replays, or ``None`` (not storable, a server error, or a
        rate-limit refusal: nothing was done, so the same key may run once the wait is over)."""
        if not self._storable or self._status >= 500 or self._status == 429:
            return None
        kept = [(k, v) for k, v in self._headers if k in replay_headers]
        return StoredResponse(self._status, kept, bytes(self._body))


async def _buffer_body(receive: Receive) -> tuple[bytes, Receive]:
    chunks = []
    more = True
    while more:
        message = await receive()
        chunks.append(message.get("body", b""))
        more = message.get("more_body", False)
    body = b"".join(chunks)
    delivered = False

    async def replay() -> Message:
        nonlocal delivered
        if not delivered:
            delivered = True
            return {"type": "http.request", "body": body, "more_body": False}
        return await receive()

    return body, replay


async def _replay(send: Send, stored: StoredResponse | None, _path: str = "") -> None:
    assert stored is not None  # DONE claims always carry the stored response
    headers = [(k.encode(), v.encode()) for k, v in stored.headers]
    headers += [(b"idempotent-replayed", b"true"), (b"content-length", str(len(stored.body)).encode())]
    await send({"type": "http.response.start", "status": stored.status, "headers": headers})
    await send({"type": "http.response.body", "body": stored.body})
