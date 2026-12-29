from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from codeleaf.common import progress
from codeleaf.common.errors import NotFound
from codeleaf.common.http.streaming import respond
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.security import Principal, require_user
from codeleaf.app.testing import Harness


class _DemoModule(ServiceModule):
    """A throwaway service used to exercise the HTTP platform."""

    name = "demo"
    counter = 0

    def register(self, ctx: ServiceContext) -> None:
        pass

    def routers(self, ctx: ServiceContext):
        router = APIRouter(prefix="/api/v1/demo")

        @router.post("/counter")
        def bump() -> dict:
            _DemoModule.counter += 1
            return {"value": _DemoModule.counter}

        @router.get("/missing")
        def missing() -> dict:
            raise NotFound("No such thing")

        @router.get("/me")
        def me(user: Principal = Depends(require_user)) -> dict:
            return {"id": user.user_id}

        @router.post("/slow")
        async def slow(request: Request):
            def work():
                progress.report(0.5, "Halfway")
                return {"done": True}

            return await respond(request, work)

        @router.post("/queued")
        async def queued(request: Request):
            return await respond(request, lambda: JSONResponse({"job": {"id": "j1"}}, status_code=202))

        return [router]


def _harness(monkeypatch) -> Harness:
    import codeleaf.common.kernel.loader as loader

    original = loader.ModuleLoader._instantiate
    monkeypatch.setattr(loader.ModuleLoader, "_instantiate",
                        lambda self, name: _DemoModule() if name == "demo" else original(self, name))
    _DemoModule.counter = 0
    return Harness(services=["demo"])


def test_errors_use_the_standard_envelope_and_carry_a_correlation_id(monkeypatch) -> None:
    h = _harness(monkeypatch)

    response = h.client.get("/api/v1/demo/missing", headers={"X-Correlation-ID": "abc-123"})

    assert response.status_code == 404
    assert response.json() == {"error": {"code": "NOT_FOUND", "message": "No such thing"}}
    assert response.headers["X-Correlation-ID"] == "abc-123"


def test_require_user_returns_401_then_resolves_a_session(monkeypatch) -> None:
    h = _harness(monkeypatch)

    assert h.anonymous().get("/api/v1/demo/me").json()["error"]["code"] == "AUTH_REQUIRED"
    assert h.login_as("u1").get("/api/v1/demo/me").json() == {"id": "u1"}


def test_idempotency_key_replays_the_first_response(monkeypatch) -> None:
    h = _harness(monkeypatch)
    headers = {"Idempotency-Key": "k1"}

    first = h.client.post("/api/v1/demo/counter", headers=headers, json={})
    second = h.client.post("/api/v1/demo/counter", headers=headers, json={})
    other_body = h.client.post("/api/v1/demo/counter", headers=headers, json={"x": 1})
    no_key = h.client.post("/api/v1/demo/counter", json={})

    assert first.json() == second.json() == {"value": 1}
    assert second.headers["Idempotent-Replayed"] == "true"
    assert other_body.status_code == 422
    assert no_key.json() == {"value": 2}


def test_cross_site_writes_are_refused(monkeypatch) -> None:
    h = _harness(monkeypatch)

    foreign = h.client.post("/api/v1/demo/counter", headers={"Origin": "https://evil.example"})
    same = h.client.post("/api/v1/demo/counter", headers={"Origin": "http://testserver"})

    assert foreign.status_code == 403
    assert foreign.json()["error"]["code"] == "ORIGIN_REJECTED"
    assert same.status_code == 200


def test_streaming_delivers_progress_then_result(monkeypatch) -> None:
    h = _harness(monkeypatch)

    plain = h.client.post("/api/v1/demo/slow")
    streamed = h.client.post("/api/v1/demo/slow", headers={"Accept": "application/x-ndjson"})
    lines = [json.loads(line) for line in streamed.text.splitlines()]

    assert plain.json() == {"done": True}
    assert lines[0]["type"] == "progress" and lines[0]["label"] == "Halfway"
    assert lines[-1] == {"type": "result", "status": 200, "body": {"done": True}}


def test_streaming_keeps_the_status_a_handler_chose(monkeypatch) -> None:
    h = _harness(monkeypatch)

    plain = h.client.post("/api/v1/demo/queued")
    streamed = h.client.post("/api/v1/demo/queued", headers={"Accept": "application/x-ndjson"})

    assert plain.status_code == 202
    assert json.loads(streamed.text.splitlines()[-1]) == {"type": "result", "status": 202,
                                                          "body": {"job": {"id": "j1"}}}


def test_health_lists_enabled_services(monkeypatch) -> None:
    h = _harness(monkeypatch)

    body = TestClient(h.app).get("/api/v1/health").json()

    assert body["services"] == ["demo"]
    assert body["database"] == "memory"


def _record(status: int, headers: list[tuple[bytes, bytes]], body: bytes):
    import asyncio

    from codeleaf.common.http.idempotency import _ResponseRecorder

    forwarded: list[dict] = []

    async def send(message) -> None:
        forwarded.append(message)

    recorder = _ResponseRecorder(send)

    async def respond() -> None:
        await recorder({"type": "http.response.start", "status": status, "headers": headers})
        await recorder({"type": "http.response.body", "body": body})

    asyncio.run(respond())
    assert len(forwarded) == 2   # the client always gets the response
    return recorder.storable_response({"content-type", "location"})


def test_recorder_keeps_only_replayable_responses() -> None:
    from codeleaf.common.http.idempotency import MAX_STORED_BYTES

    json_type = (b"content-type", b"application/json")
    kept = _record(201, [json_type, (b"x-other", b"1")], b"{}")
    assert kept is not None and kept.status == 201 and kept.headers == [("content-type", "application/json")]
    assert _record(500, [json_type], b"{}") is None
    assert _record(200, [json_type, (b"set-cookie", b"s=1")], b"{}") is None
    assert _record(200, [(b"content-type", b"application/x-ndjson")], b"{}") is None
    assert _record(200, [json_type], b"x" * (MAX_STORED_BYTES + 1)) is None


# Middleware chain: correlation, origin guard, telemetry ------------------------
class _Recorded:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def record(self, **fields) -> None:
        self.rows.append(fields)


def _recording_harness(monkeypatch) -> tuple[Harness, _Recorded]:
    from codeleaf.common.telemetry import RequestLog

    recorded = _Recorded()
    monkeypatch.setattr(RequestLog, "record", lambda self, **fields: recorded.record(**fields))
    return _harness(monkeypatch), recorded


def test_foreign_origin_is_refused_before_telemetry_with_one_correlation_header(monkeypatch) -> None:
    h, recorded = _recording_harness(monkeypatch)

    foreign = h.client.post("/api/v1/demo/counter", headers={"Origin": "https://evil.example"})

    assert foreign.status_code == 403
    assert foreign.json() == {"error": {"code": "ORIGIN_REJECTED", "message": "Cross-site request refused"}}
    assert len(foreign.headers.get_list("x-correlation-id")) == 1
    assert recorded.rows == []


def test_tracked_requests_are_recorded_with_the_echoed_correlation_id(monkeypatch) -> None:
    h, recorded = _recording_harness(monkeypatch)

    ok = h.client.post("/api/v1/demo/counter", headers={"Origin": "http://testserver", "X-Correlation-ID": "c-1"})
    h.client.get("/api/v1/admin/anything")
    unsafe_id = h.client.get("/api/v1/demo/missing", headers={"X-Correlation-ID": "bad id!"})

    assert ok.status_code == 200 and ok.headers["X-Correlation-ID"] == "c-1"
    assert unsafe_id.headers["X-Correlation-ID"] != "bad id!"
    assert [(r["path"], r["status"], r["correlation_id"]) for r in recorded.rows][0] == \
        ("/api/v1/demo/counter", 200, "c-1")
    assert all(not r["path"].startswith("/api/v1/admin/") for r in recorded.rows)
    assert recorded.rows[-1]["error"] == "NOT_FOUND: No such thing"
    assert recorded.rows[-1]["subject"].startswith("ip:")


def test_same_origin_or_allow_list_policy() -> None:
    from starlette.datastructures import Headers

    from codeleaf.common.http.middleware import SameOriginOrAllowList

    def headers(**values: str) -> Headers:
        return Headers({k.replace("_", "-"): v for k, v in values.items()})

    policy = SameOriginOrAllowList(["https://app.example/"])
    trusting = SameOriginOrAllowList((), trust_forwarded=True)

    assert policy.allows(headers(host="api.example"))  # no Origin: server-to-server
    assert policy.allows(headers(origin="https://app.example", host="api.example"))
    assert policy.allows(headers(origin="https://api.example/", host="api.example"))
    assert not policy.allows(headers(origin="https://evil.example", host="api.example"))
    assert not policy.allows(headers(origin="https://public.example", host="internal",
                                     x_forwarded_host="public.example"))
    assert trusting.allows(headers(origin="https://public.example", host="internal",
                                   x_forwarded_host="public.example"))


def test_idempotency_scope_uses_the_trusted_forwarded_ip(monkeypatch) -> None:
    h = _harness(monkeypatch)
    from codeleaf.common.http.middleware import CorrelationMiddleware

    # Trust forwarded headers as production does.
    for middleware in h.app.user_middleware:
        if middleware.cls is CorrelationMiddleware:
            middleware.kwargs["trust_forwarded"] = True
    h.app.middleware_stack = h.app.build_middleware_stack()
    key = {"Idempotency-Key": "same"}

    first = h.client.post("/api/v1/demo/counter", json={}, headers={**key, "X-Forwarded-For": "1.1.1.1"})
    other_ip = h.client.post("/api/v1/demo/counter", json={"x": 1}, headers={**key, "X-Forwarded-For": "2.2.2.2"})
    replay = h.client.post("/api/v1/demo/counter", json={}, headers={**key, "X-Forwarded-For": "1.1.1.1"})

    assert first.json() == {"value": 1}
    assert other_ip.status_code == 200 and other_ip.json() == {"value": 2}
    assert replay.headers["Idempotent-Replayed"] == "true" and replay.json() == {"value": 1}


# Telemetry of requests nobody waits for ------------------------------------------
def _observed(app, *, leave_after: float | None = None) -> tuple[list[dict], list[object]]:
    """Run one request through the telemetry middleware, cancelled after ``leave_after`` seconds:
    (the rows, the threads they were recorded on)."""
    import asyncio
    import threading

    from codeleaf.common.http.middleware import RequestTelemetryMiddleware

    recorded, threads = _Recorded(), []

    class Recorder:
        def record(self, **fields) -> None:
            threads.append(threading.current_thread())
            recorded.record(**fields)

    async def nothing(*_args) -> dict:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> None:
        scope = {"type": "http", "method": "POST", "path": "/api/v1/executions", "headers": [], "state": {}}
        task = asyncio.create_task(RequestTelemetryMiddleware(app, recorder=Recorder())(scope, nothing, nothing))
        if leave_after is not None:
            await asyncio.sleep(leave_after)
            task.cancel()
        await asyncio.wait({task})

    asyncio.run(run())
    return recorded.rows, threads


def test_a_caller_that_leaves_before_the_answer_is_not_a_server_error() -> None:
    import asyncio

    async def slow(_scope, _receive, send) -> None:
        await asyncio.sleep(5)

    async def streaming(_scope, _receive, send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await asyncio.sleep(5)

    async def broken(_scope, _receive, _send) -> None:
        raise RuntimeError("boom")

    left = _observed(slow, leave_after=0.05)[0]
    assert [(r["status"], r["error"].partition(":")[0]) for r in left] == [(499, "CLIENT_CLOSED")]
    assert [r["status"] for r in _observed(streaming, leave_after=0.05)[0]] == [200]
    assert [(r["status"], r["error"]) for r in _observed(broken)[0]] == [(500, "INTERNAL")]


def test_telemetry_is_recorded_off_the_event_loop() -> None:
    import threading

    async def fine(_scope, _receive, send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})

    rows, threads = _observed(fine)
    assert len(rows) == 1 and threads != [threading.current_thread()]


def test_a_stream_is_recorded_with_the_status_of_its_result_line() -> None:
    from codeleaf.common.errors import AppError
    from codeleaf.common.http.streaming import _result_line

    class Broken(AppError):
        status = 500
        code = "JOB_FAILED"

    def failing() -> None:
        raise Broken("no grade")

    def recorded(work) -> list[tuple[int, str]]:
        async def app(_scope, _receive, send) -> None:
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": _result_line(work, 200), "more_body": False})

        return [(row["status"], row["error"]) for row in _observed(app)[0]]

    assert recorded(failing) == [(500, "JOB_FAILED: no grade")]
    assert recorded(lambda: {"error": "text of the program"}) == [(200, "")]
