"""Runtime building blocks tested without wasmtime, a JDK or TeaVM assets."""

from __future__ import annotations

import threading
from types import SimpleNamespace

import pytest

from codeleaf.contracts.execution import CaseResult, CaseStatus, Language
from codeleaf.services.execution.application.registry import RunnerRegistry
from codeleaf.services.execution.domain import results
from codeleaf.services.execution.domain.budget import BatchBudget
from codeleaf.services.execution.domain.errors import RuntimeUnavailable
from codeleaf.services.execution.domain.model import RunLimits
from codeleaf.services.execution.infrastructure.sandbox import clang_runner, wasi
from codeleaf.services.execution.infrastructure.sandbox.java import teavm
from codeleaf.services.execution.infrastructure.sandbox.java.native import NativeJavaEngine
from codeleaf.services.execution.infrastructure.sandbox.java.protocol import b64
from codeleaf.services.execution.infrastructure.sandbox.java.trusted_probe import TrustedJavaProbe
from codeleaf.services.execution.tests.fakes import FakeRunner

LIMITS = RunLimits(run_timeout=2, compile_timeout=5, output_limit=4096)


# RunnerRegistry.runners_for ------------------------------------------------------
def test_runners_for_lists_a_shared_runner_once_in_input_order() -> None:
    clang, python = FakeRunner(Language.C, Language.CPP, engine="clang"), FakeRunner(Language.PYTHON)
    registry = RunnerRegistry()
    registry.register(clang)
    registry.register(python)

    assert registry.runners_for([Language.CPP, Language.PYTHON, Language.C]) == [clang, python]
    assert registry.runners_for([Language.PYTHON, Language.C]) == [python, clang]
    assert registry.runners_for([Language.JAVA, Language.JAVASCRIPT]) == []
    assert registry.runners() == [python, clang]


# TrustedJavaProbe ----------------------------------------------------------------
def test_trusted_probe_delegates_with_a_budget_of_the_configured_seconds() -> None:
    seen: dict[str, object] = {}
    answer = CaseResult(status=CaseStatus.OK, stdout="ok")

    class Java:
        def run_trusted(self, source: str, *, budget: BatchBudget) -> CaseResult:
            seen["source"], seen["remaining"] = source, budget.remaining()
            return answer

    pool = SimpleNamespace(isolation_mode=lambda: "seccomp + bytecode verifier")
    probe = TrustedJavaProbe(Java(), pool, budget_seconds=12.0, monotonic=lambda: 50.0)

    assert probe.run_trusted_java("class P {}") is answer
    assert seen == {"source": "class P {}", "remaining": 12.0}
    assert probe.isolation_mode() == "seccomp + bytecode verifier"


def test_trusted_probe_passes_through_a_missing_jdk() -> None:
    java = SimpleNamespace(run_trusted=lambda source, *, budget: None)
    probe = TrustedJavaProbe(java, SimpleNamespace(isolation_mode=lambda: "x"), budget_seconds=1.0)
    assert probe.run_trusted_java("class P {}") is None


# wasi ----------------------------------------------------------------------------
class _TrapCode:
    INTERRUPT = "interrupt-code"


FAKE_WASMTIME = SimpleNamespace(TrapCode=_TrapCode)


class _Failure(Exception):
    def __init__(self, message: str, trap_code: object = None) -> None:
        super().__init__(message)
        if trap_code is not None:
            self.trap_code = trap_code


def test_classify_an_interrupt_trap_code_as_timeout() -> None:
    assert wasi._classify_failure(_Failure("wasm trap", _TrapCode.INTERRUPT), FAKE_WASMTIME) == \
        (results.TIMEOUT_EXIT, True, "")


def test_classify_an_interrupt_message_without_trap_code_as_timeout() -> None:
    assert wasi._classify_failure(_Failure("error: Interrupt while executing"), FAKE_WASMTIME) == \
        (results.TIMEOUT_EXIT, True, "")


def test_classify_a_plain_trap_with_its_summary() -> None:
    assert wasi._classify_failure(_Failure("wasm trap: integer divide by zero"), FAKE_WASMTIME) == \
        (results.TRAP_EXIT, False, "integer division by zero")


def test_wasi_result_maps_to_raw_run() -> None:
    raw = wasi.WasiResult(exit_code=3, stdout="hé".encode(), stderr=b"err", timed_out=True, trap="stack overflow",
                          output_truncated=True, duration=1.2345)

    run = raw.to_raw_run()
    assert run == results.RawRun(stdout="hé", stderr="err", exit_code=3, duration_ms=1234, timed_out=True,
                                 truncated=True, trap="stack overflow")
    assert raw.to_raw_run(stderr="already decoded").stderr == "already decoded"
    assert raw.to_raw_run(stderr="").stderr == ""


# Clang profiles ------------------------------------------------------------------
_CC1_HEAD = ["clang", "-cc1", "-triple", "wasm32-wasi", "-emit-obj", "-disable-free", "-isysroot", "/",
             "-resource-dir", "/lib/clang/22", "-fgnuc-version=4.2.1"]
_SHARED_INCLUDES = ["-internal-isystem", "/lib/clang/22/include", "-internal-isystem", "/include/wasm32-wasi",
                    "-internal-isystem", "/include"]
_LINK_HEAD = ["wasm-ld", "-z", f"stack-size={8 << 20}", "-L/lib/wasm32-wasi", "/lib/wasm32-wasi/crt1.o",
              "/work/main.o", "-lc"]
_LINK_TAIL = ["-lm", "-L/lib/clang/22/lib/wasi", "-lclang_rt.builtins-wasm32", "-o", "/work/main.wasm"]


def test_c_profile_arguments() -> None:
    profile = clang_runner.PROFILES[Language.C]
    assert clang_runner._cc1_args(profile) == [
        *_CC1_HEAD, *_SHARED_INCLUDES, "-ferror-limit", "19", "-O2", "-o", "/work/main.o", "-std=gnu17",
        "-x", "c", "/work/main.c"]
    assert clang_runner._link_args(profile) == [*_LINK_HEAD, *_LINK_TAIL]
    assert profile.link_label == "libc"


def test_cpp_profile_arguments() -> None:
    profile = clang_runner.PROFILES[Language.CPP]
    assert clang_runner._cc1_args(profile) == [
        *_CC1_HEAD, "-internal-isystem", "/include/c++/v1", "-internal-isystem", "/include/wasm32-wasi/c++/v1",
        *_SHARED_INCLUDES, "-ferror-limit", "19", "-O2", "-o", "/work/main.o", "-std=gnu++17",
        "-x", "c++", "/work/main.cpp"]
    assert clang_runner._link_args(profile) == [*_LINK_HEAD, "-lc++", "-lc++abi", *_LINK_TAIL]
    assert profile.link_label == "libc, libc++"


def test_clang_runner_languages_come_from_the_profiles() -> None:
    assert clang_runner.ClangRunner.languages == (Language.C, Language.CPP)


# NativeJavaEngine on run_resumable -----------------------------------------------
class _Server:
    def __init__(self, *lines: str | None) -> None:
        self.lines = list(lines)
        self.requests = 0
        self.sent: list[str] = []
        self.killed = False

    def send(self, text: str) -> None:
        self.sent.append(text)

    def read(self, timeout: float) -> str | None:
        return self.lines.pop(0) if self.lines else None

    def kill(self) -> None:
        self.killed = True

    def exit_code(self) -> int:
        return 0

    def alive(self) -> bool:
        return not self.killed


class _Pool:
    def __init__(self, *servers: _Server) -> None:
        self.servers = list(servers)
        self.released: list[bool] = []

    def has_idle(self) -> bool:
        return False

    def acquire(self, startup_budget: float) -> _Server:
        return self.servers.pop(0)

    def release(self, server: _Server, healthy: bool) -> None:
        self.released.append(healthy)


def test_native_engine_resumes_after_a_time_limit_on_a_fresh_server() -> None:
    first = _Server("COMPILED Main", f"CASE 0 0 - {b64('a')} ", f"CASE 1 124 T {b64('')} ", "DONE recycle")
    second = _Server("COMPILED Main", f"CASE 0 0 - {b64('c')} ", "DONE")
    pool = _Pool(first, second)

    out = NativeJavaEngine(pool).run("class Main {}", ["1", "2", "3"], main_file="Main.java", entry_class="Main",
                                     limits=LIMITS, budget=BatchBudget(60))

    assert [r.status for r in out] == [CaseStatus.OK, CaseStatus.TIMEOUT, CaseStatus.OK]
    assert out[0].stdout == "a" and out[2].stdout == "c"
    assert f"STDIN {b64('3')}" in second.sent[0] and f"STDIN {b64('1')}" not in second.sent[0]
    assert pool.released == [False, True]


def test_native_engine_compile_error_answers_every_input() -> None:
    pool = _Pool(_Server(f"DIAG ERROR 1 1 Main.java {b64('bad')}", "COMPILE_ERROR", "DONE"))
    out = NativeJavaEngine(pool).run("x", ["1", "2"], main_file="Main.java", entry_class="Main", limits=LIMITS,
                                     budget=BatchBudget(60))
    assert [r.status for r in out] == [CaseStatus.COMPILE_ERROR] * 2


# TeaVMEngine on run_resumable ----------------------------------------------------
def test_teavm_engine_continues_after_a_timeout_in_a_fresh_child(tmp_path, monkeypatch) -> None:
    (tmp_path / "compiler.wasm").write_bytes(b"")
    scripts = [
        [{"type": "compiled"}, {"stdout": "a", "exitCode": 0}, teavm._TIMEOUT],
        [{"type": "compiled"}, {"stdout": "c", "exitCode": 0}],
    ]
    requests: list[dict] = []

    class FakeChild:
        def __init__(self, request: dict, teavm_dir) -> None:
            requests.append(request)
            self.messages = scripts.pop(0)

        def next(self, timeout: float):
            return self.messages.pop(0) if self.messages else None

        def kill(self) -> None:
            pass

    monkeypatch.setattr(teavm, "_Child", FakeChild)
    engine = teavm.TeaVMEngine(tmp_path, threading.BoundedSemaphore(1))
    source = "public class Main { public static void main(String[] a) {} }"

    out = engine.run(source, ["1", "2", "3"], main_file="Main.java", entry_class="Main", limits=LIMITS,
                     budget=BatchBudget(60))

    assert [r.status for r in out] == [CaseStatus.OK, CaseStatus.TIMEOUT, CaseStatus.OK]
    assert out[2].stdout == "c" and [r["stdins"] for r in requests] == [["1", "2", "3"], ["3"]]


def test_teavm_engine_requires_its_bundle(tmp_path) -> None:
    with pytest.raises(RuntimeUnavailable):
        teavm.TeaVMEngine(tmp_path, threading.BoundedSemaphore(1)).run(
            "class Main {}", ["1"], main_file="Main.java", entry_class="Main", limits=LIMITS, budget=BatchBudget(60))
