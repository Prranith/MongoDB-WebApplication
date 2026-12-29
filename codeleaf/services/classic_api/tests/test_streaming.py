"""Streams through the classic routes arrive as v1 produces them, and nothing outlives its reader."""

from __future__ import annotations

import asyncio
import contextvars
import json
import threading
from contextlib import aclosing
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

from codeleaf.app.testing import Harness
from codeleaf.common import progress
from codeleaf.services.classic_api.gateway import StreamingASGITransport, V1Gateway, classic_stream
from codeleaf.services.execution.application.runs import PlaygroundRuns
from codeleaf.services.mongo_playground.application.service import MongoPlaygroundService
from codeleaf.services.sql_playground.application.service import SqlPlaygroundService

SERVICES = ["jobs", "execution", "datasets", "mongo_playground", "sql_playground", "analytics", "classic_api"]
WAIT = 5.0


class Visitor:
    """A raw ASGI client: sees every body chunk when the app sends it, and can leave at any time."""

    def __init__(self, app: Any, path: str, body: dict[str, Any], accept: str = "application/x-ndjson") -> None:
        payload = json.dumps(body).encode()
        self._scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST",
                       "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"", "root_path": "",
                       "server": ("testserver", 80), "client": ("127.0.0.1", 1), "headers": [
                           (b"host", b"testserver"), (b"accept", accept.encode()),
                           (b"content-type", b"application/json"), (b"content-length", str(len(payload)).encode())]}
        self._incoming: asyncio.Queue = asyncio.Queue()
        self._incoming.put_nowait({"type": "http.request", "body": payload, "more_body": False})
        self._sent: asyncio.Queue = asyncio.Queue()
        self._app = app
        self.task: asyncio.Task | None = None

    def visit(self) -> None:
        self.task = asyncio.create_task(self._app(self._scope, self._incoming.get, self._sent.put))

    def leave(self) -> None:
        self._incoming.put_nowait({"type": "http.disconnect"})

    async def event(self) -> dict[str, Any] | None:
        """The next NDJSON event, or None at the end of the answer."""
        while True:
            message = await asyncio.wait_for(self._sent.get(), WAIT)
            if message["type"] == "http.response.body":
                if message.get("body"):
                    return json.loads(message["body"])
                if not message.get("more_body"):
                    return None


@pytest.fixture
def app(tmp_path: Path):
    return Harness(SERVICES, env={"CODELEAF_RUNTIME_DIR": str(tmp_path / "r"),
                                  "CODELEAF_RUNTIME_CACHE": str(tmp_path / "c")}).app


@pytest.mark.parametrize(("path", "body", "owner", "method"), [
    ("/api/sandbox/run", {"language": "javascript", "code": "1"}, PlaygroundRuns, "submit"),
    ("/api/query", {"query": "db.users.find({})"}, MongoPlaygroundService, "run_query"),
    ("/api/sql/run", {"query": "select 1"}, SqlPlaygroundService, "run_query"),
])
def test_stages_arrive_while_the_work_is_still_running(app, monkeypatch, path, body, owner, method) -> None:
    finish = threading.Event()
    original = getattr(owner, method)

    def slow(self, *args, **kwargs):
        progress.report(0.01, "Slow step", stage="prepare")
        assert finish.wait(WAIT), "the reader never saw the slow step"
        return original(self, *args, **kwargs)

    monkeypatch.setattr(owner, method, slow)

    async def scenario() -> None:
        visitor = Visitor(app, path, body)
        visitor.visit()
        assert (await visitor.event())["label"] == "Request received by the CodeLeaf server"
        assert (await visitor.event())["label"] == "Slow step"
        assert not finish.is_set()          # both lines arrived before the work could end
        finish.set()
        events = []
        while (event := await visitor.event()) is not None:
            events.append(event)
        assert events[-1]["type"] == "result" and events[-1]["httpStatus"] == 200
        assert events[-1]["data"]["status"] in {"ok", "empty"}
        await visitor.task

    asyncio.run(scenario())


def test_received_line_does_not_wait_for_v1_to_answer(app, monkeypatch) -> None:
    async def never(self, *args, **kwargs):
        await asyncio.Event().wait()

    monkeypatch.setattr(V1Gateway, "stream", never)

    async def scenario() -> None:
        visitor = Visitor(app, "/api/sql/run", {"query": "select 1"})
        visitor.visit()
        assert (await visitor.event())["percent"] == 2
        visitor.leave()
        await asyncio.wait_for(visitor.task, WAIT)

    asyncio.run(scenario())


def test_a_visitor_who_leaves_leaves_no_task_behind(app, monkeypatch) -> None:
    release = threading.Event()

    def stuck(self, *args, **kwargs):
        progress.report(0.01, "Slow step")
        release.wait(WAIT)

    monkeypatch.setattr(SqlPlaygroundService, "run_query", stuck)

    async def scenario() -> None:
        before = asyncio.all_tasks()
        visitor = Visitor(app, "/api/sql/run", {"query": "select 1"})
        visitor.visit()
        await visitor.event()
        await visitor.event()
        visitor.leave()
        await asyncio.wait_for(visitor.task, 1.0)    # well before the work ends
        await asyncio.sleep(0)
        assert asyncio.all_tasks() == before
        release.set()

    asyncio.run(scenario())


# The transport ------------------------------------------------------------------------
_who: contextvars.ContextVar[str] = contextvars.ContextVar("who", default="nobody")


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=StreamingASGITransport(app), base_url="http://testserver")


def test_transport_passes_the_request_and_the_context_through() -> None:
    app = FastAPI()

    @app.post("/echo")
    async def echo(request: Request):
        seen = {"q": request.query_params["q"], "body": (await request.body()).decode(), "who": _who.get()}
        _who.set("the app")
        return JSONResponse(seen, status_code=201, headers={"x-a": "1"})

    async def scenario() -> None:
        _who.set("caller")
        async with _client(app) as client:
            response = await client.post("/echo", params={"q": "a b"}, content=b"hello")
        assert response.status_code == 201 and response.headers["x-a"] == "1"
        assert response.json() == {"q": "a b", "body": "hello", "who": "caller"}
        assert _who.get() == "caller"

    asyncio.run(scenario())


def test_transport_errors_before_the_answer_are_raised_and_after_it_end_the_body() -> None:
    async def fails_first(scope, receive, send):
        raise LookupError("no answer")

    async def fails_later(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"partial", "more_body": True})
        raise LookupError("half way")

    async def scenario() -> None:
        async with _client(fails_first) as client:
            with pytest.raises(LookupError):
                await client.get("/")
        async with _client(fails_later) as client:
            assert (await client.get("/")).content == b"partial"

    asyncio.run(scenario())


def test_transport_slows_a_fast_app_down_and_stops_it_when_the_reader_closes() -> None:
    sent: list[int] = []
    stopped: list[str] = []

    async def endless(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        try:
            while True:
                await send({"type": "http.response.body", "body": b"x", "more_body": True})
                sent.append(1)
        except asyncio.CancelledError:
            stopped.append("cancelled")
            raise

    async def scenario() -> None:
        before = asyncio.all_tasks()
        async with _client(endless) as client, client.stream("GET", "/") as response:
            async with aclosing(response.aiter_raw()) as chunks:
                assert await anext(chunks) == b"x"
            await asyncio.sleep(0.01)
            assert len(sent) < 50
        assert stopped == ["cancelled"]
        await asyncio.sleep(0.01)
        assert asyncio.all_tasks() == before

    asyncio.run(scenario())


def test_a_failure_after_the_first_line_is_the_result_line() -> None:
    app = FastAPI()

    @app.post("/api/v1/work")
    async def work():
        async def lines():
            yield b'{"type":"result","status":200,"body":{}}\n'
        return StreamingResponse(lines(), media_type="application/x-ndjson")

    @app.post("/api/work")
    async def classic(request: Request):
        def broken(status, body):
            raise KeyError("shape")
        return classic_stream(V1Gateway(request), "/work", {}, broken)

    async def scenario() -> None:
        async with _client(app) as client:
            lines = [json.loads(line) for line in (await client.post("/api/work")).text.splitlines()]
        assert lines[-1]["type"] == "result" and lines[-1]["httpStatus"] == 500
        assert lines[-1]["data"]["status"] == "error"

    asyncio.run(scenario())


# JSON and NDJSON say the same ------------------------------------------------------------
@pytest.mark.parametrize(("path", "body"), [
    ("/api/query", {"query": "db.users.find({}).limit(2)"}),
    ("/api/query", {"query": "db.users.find({a:)"}),
    ("/api/query", {"query": "db.users.countDocuments({})"}),
    ("/api/sql/run", {"query": "select * from users limit 2"}),
    ("/api/sql/run", {"query": "delete from users where userid = 'usr_1005'; select 1 as a"}),
    ("/api/sql/run", {"query": "select * from nowhere"}),
    ("/api/sql/run", {"query": "attach database 'x' as y"}),
])
def test_json_and_streamed_answers_are_the_same(tmp_path: Path, path: str, body: dict[str, Any]) -> None:
    client = Harness(SERVICES, env={"CODELEAF_RUNTIME_DIR": str(tmp_path / "r")}).anonymous()
    plain = client.post(path, json=body)
    assert plain.headers["content-type"] == "application/json"
    streamed = [json.loads(line) for line in
                client.post(path, json=body, headers={"Accept": "application/x-ndjson"}).text.splitlines()]
    result = streamed[-1]
    assert result["httpStatus"] == plain.status_code == 200
    timing = {"timing_ms", "duration"}
    assert ({k: v for k, v in result["data"].items() if k not in timing}
            == {k: v for k, v in plain.json().items() if k not in timing})
    stages = [event["stage"] for event in streamed[:-1]]
    failed = plain.json()["status"] == "error"
    assert stages[0] == "queued" and stages[-1] == ("error" if failed else "done")
    if not failed:
        assert [stage for stage in stages if stage in ("validate", "load", "run", "format")] == [
            "validate", "load", *(["run"] * stages.count("run")), "format"]
    percents = [event["percent"] for event in streamed[:-1]]
    assert percents == sorted(percents) and percents[-1] == 100
