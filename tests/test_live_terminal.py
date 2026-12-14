"""Live terminal: streamed output, typed input, ownership, Java and JavaScript modes."""

import json
import os
import threading
import time
from unittest.mock import patch

import pytest

from api.index import app
from services.compiler import live_terminal

client = app.test_client()
app.testing = True


class Feeder:
    """Collects events and, once the session id is known, types input like the browser."""

    def __init__(self, inputs=(), owner="u1", delay=0.3):
        self.events = []
        self.inputs = list(inputs)
        self.owner = owner
        self.delay = delay

    def emit(self, event):
        self.events.append(event)
        if event["type"] == "session":
            threading.Thread(target=self._type, args=(event["id"],), daemon=True).start()

    def _type(self, session_id):
        for seq, item in enumerate(self.inputs):
            time.sleep(self.delay)
            assert live_terminal.push_input(session_id, self.owner, {"seq": seq, **item})

    def text(self, kind="out"):
        return "".join(e["data"] for e in self.events if e["type"] == kind)

    def exit(self):
        return next(e for e in self.events if e["type"] == "exit")


def test_input_is_applied_in_order_even_when_it_arrives_out_of_order():
    session = live_terminal.Session("owner")
    try:
        for seq in (2, 0, 1):
            assert live_terminal.push_input(session.id, "owner", {"seq": seq, "kind": "in", "data": f"{seq}\n"})
        got = []
        for _ in range(20):
            got += session.next_items(0.01)
            if len(got) == 3:
                break
        assert [item["data"] for item in got] == ["0\n", "1\n", "2\n"]
    finally:
        session.close()


def test_only_the_owner_can_type_into_a_session():
    session = live_terminal.Session("alice")
    try:
        assert not live_terminal.push_input(session.id, "mallory", {"seq": 0, "kind": "in", "data": "x"})
        assert not live_terminal.push_input("no-such-session", "alice", {"seq": 0, "kind": "in", "data": "x"})
        with pytest.raises(ValueError):
            live_terminal.push_input(session.id, "alice", {"seq": 0, "kind": "shell", "data": "rm"})
    finally:
        session.close()


needs_quickjs = pytest.mark.skipif(__import__("importlib").util.find_spec("quickjs") is None,
                                   reason="quickjs is not installed (no wheel for this Python)")


@needs_quickjs
def test_javascript_reads_typed_lines_live():
    code = "const a = Number(readline()); console.log('got ' + a); const b = Number(readline()); console.log('sum = ' + (a + b));"
    feeder = Feeder([{"kind": "in", "data": "5\n"}, {"kind": "in", "data": "10\n"}])
    live_terminal.run_session("javascript", code, "u1", feeder.emit)
    assert feeder.exit()["code"] == 0, feeder.events
    assert "got 5" in feeder.text() and "sum = 15" in feeder.text()


@needs_quickjs
def test_javascript_infinite_loop_is_stopped_by_ctrl_c():
    feeder = Feeder([{"kind": "kill"}], delay=0.8)
    started = time.monotonic()
    live_terminal.run_session("javascript", "while (true) {}", "u1", feeder.emit)
    assert time.monotonic() - started < 10
    assert feeder.exit()["code"] != 0


NO_LIVE_JAVA = patch("services.compiler.sandbox.java_native.live_process", side_effect=RuntimeError("no jdk"))


def test_java_reads_typed_lines_live():
    code = ("import java.util.*; public class Main { public static void main(String[] a) {"
            " Scanner s = new Scanner(System.in); System.out.print(\"a? \"); int x = s.nextInt();"
            " System.out.println(\"got \" + x); System.out.print(\"b? \"); int y = s.nextInt();"
            " System.out.println(\"sum = \" + (x + y)); } }")
    try:
        from services.compiler.sandbox import java_native
        assert java_native.available()
    except Exception:
        pytest.skip("no Java runtime")
    feeder = Feeder([{"kind": "in", "data": "5\n"}, {"kind": "in", "data": "10\n"}], delay=3)
    live_terminal.run_session("java", code, "u1", feeder.emit, "Main.java")
    if any("live_java" in str(e) for e in feeder.events):
        pytest.skip("no Java runtime")
    assert feeder.exit()["code"] == 0, feeder.events
    assert "a? " in feeder.text() and "sum = 15" in feeder.text()
    assert {"type": "status", "data": "running"} in feeder.events


def test_java_without_input_runs_immediately():
    with NO_LIVE_JAVA, patch("services.compiler.compiler_service.CompilerService.run_code",
               return_value={"stdout": "hi\n", "stderr": "", "code": 0}) as run:
        feeder = Feeder()
        live_terminal.run_session("java", 'public class Main { public static void main(String[] a) { System.out.println("hi"); } }', "u1", feeder.emit)
    assert run.call_args.args[2] == "" and feeder.text() == "hi\n" and feeder.exit()["code"] == 0


def test_java_gathers_input_until_ctrl_d_then_runs():
    code = "import java.util.*; public class Main { public static void main(String[] a) { Scanner s = new Scanner(System.in); } }"
    with NO_LIVE_JAVA, patch("services.compiler.compiler_service.CompilerService.run_code",
               return_value={"stdout": "15\n", "stderr": "", "code": 0}) as run:
        feeder = Feeder([{"kind": "in", "data": "5\n"}, {"kind": "in", "data": "10\n"}, {"kind": "eof"}], delay=0.1)
        live_terminal.run_session("java", code, "u1", feeder.emit)
    assert run.call_args.args[2] == "5\n10\n"
    assert "Ctrl+D" in feeder.text("err") and feeder.text() == "15\n"


def test_unknown_language_is_reported():
    feeder = Feeder()
    live_terminal.run_session("cobol", "", "u1", feeder.emit)
    assert feeder.exit()["code"] == 1 and "not available" in feeder.text("err")


@pytest.mark.skipif(not live_terminal.supported(), reason="named pipes need Linux")
def test_python_prompts_appear_before_input_is_typed():
    code = "n = int(input('Enter number n: '))\nm = int(input('Enter number 2: '))\nprint('sum =', n + m)\n"
    feeder = Feeder([{"kind": "in", "data": "5\n"}, {"kind": "in", "data": "10\n"}], delay=1.0)
    live_terminal.run_session("python", code, "u1", feeder.emit)
    assert "Enter number n: " in feeder.text() and "sum = 15" in feeder.text()


def test_stream_route_returns_ndjson_and_input_route_rejects_unknown_session():
    res = client.post("/api/sandbox/interactive", json={"language": "cobol", "code": ""})
    lines = [json.loads(line) for line in res.get_data(as_text=True).splitlines() if line.strip()]
    assert res.mimetype == "application/x-ndjson"
    assert lines[0]["type"] == "session" and lines[-1]["type"] == "exit"
    missing = client.post("/api/sandbox/interactive/nope/input", json={"seq": 0, "kind": "in", "data": "x"})
    assert missing.status_code == 404


def test_time_limit_defaults_to_60_and_is_capped_at_180():
    assert live_terminal.max_seconds() == 60
    assert live_terminal.max_seconds(120) == 120
    assert live_terminal.max_seconds("999") == 180
    assert live_terminal.max_seconds("junk") == 60
    assert "Settings" in live_terminal.limit_note(60)
