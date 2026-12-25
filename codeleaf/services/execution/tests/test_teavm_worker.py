"""The TeaVM child's protocol, driven with a fake SpiderMonkey (no PythonMonkey needed)."""

from __future__ import annotations

import asyncio
import json

import pytest

from codeleaf.services.execution.infrastructure.sandbox.java import teavm_worker

RUNTIME = "var a=1;function boot(){}export{boot as load};"


class FakeMonkey:
    def __init__(self, compiled: dict, *, bridge: bool = False) -> None:
        self.compiled = compiled
        self.bridge = bridge
        self.setup_args: tuple = ()
        self.runs: list[str] = []

    def eval(self, code: str):
        if code == "typeof globalThis.python":
            return "object" if self.bridge else "undefined"
        if code == "globalThis.__codeleafSetup":
            async def setup(*args):
                self.setup_args = args
            return setup
        if code == "globalThis.__codeleafCompile":
            return lambda files, launcher: json.dumps(self.compiled)
        if code == "globalThis.__codeleafRun":
            async def run(stdin):
                self.runs.append(stdin)
                return json.dumps({"stdout": f"out:{stdin}", "stderr": "", "exitCode": 0, "failure": None,
                                   "unsupported": None, "limited": False})
            return run
        return None


@pytest.fixture
def request_for(tmp_path):
    (tmp_path / "compiler.wasm-runtime.js").write_text(RUNTIME, encoding="utf-8")
    for name in ("compiler.wasm", "compile-classlib-teavm.bin", "runtime-classlib-teavm.bin"):
        (tmp_path / name).write_bytes(name.encode())
    return {"teavmDir": str(tmp_path), "exitMarker": "X", "unsupportedMarker": "U", "files": {"Main.java": ""},
            "launcher": "Main", "stdins": ["1", None]}


def _serve(monkeypatch, pm, request) -> list[dict]:
    sent: list[dict] = []
    monkeypatch.setattr(teavm_worker, "emit", sent.append)
    asyncio.run(teavm_worker.serve(pm, request))
    return sent


def test_a_compiled_program_runs_every_input_in_order(monkeypatch, request_for) -> None:
    pm = FakeMonkey({"stage": "done", "diagnostics": []})
    sent = _serve(monkeypatch, pm, request_for)
    assert [m["type"] for m in sent] == ["stage", "compiled", "result", "result", "done"]
    assert [m["stdout"] for m in sent if m["type"] == "result"] == ["out:1", "out:"]
    assert pm.setup_args[0] == bytearray(b"compiler.wasm")


@pytest.mark.parametrize(("stage", "expected"), [
    ("javac", {"type": "compile_error", "diagnostics": [
        {"severity": "ERROR", "file": "Main.java", "line": 3, "column": 0, "message": "boom"}]}),
    ("generate", {"type": "unsupported", "detail": ["boom"],
                  "reason": "a part of the Java class library that the TeaVM runtime does not provide"}),
    ("imports", {"type": "unsupported", "reason": "host interop, which the TeaVM runtime blocks"}),
])
def test_each_failed_stage_reports_once_and_stops(monkeypatch, request_for, stage, expected) -> None:
    diagnostics = [{"severity": "ERROR", "file": "Main.java", "line": 3, "column": None, "message": "boom"}]
    pm = FakeMonkey({"stage": stage, "diagnostics": diagnostics})
    assert _serve(monkeypatch, pm, request_for) == [{"type": "stage", "stage": "javac"}, expected]
    assert pm.runs == []


def test_a_python_bridge_in_the_js_world_refuses_to_run(monkeypatch, request_for) -> None:
    sent = _serve(monkeypatch, FakeMonkey({"stage": "done"}, bridge=True), request_for)
    assert sent == [{"type": "unavailable", "reason": "unexpected Python bridge in the Java runtime"}]
