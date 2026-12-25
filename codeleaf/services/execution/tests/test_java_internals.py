"""Java protocol, TeaVM source preparation and the seccomp filter, without a JVM."""

from __future__ import annotations

import pytest

from codeleaf.contracts.execution import CaseStatus
from codeleaf.services.execution.domain.errors import Restricted, Unsupported
from codeleaf.services.execution.domain.model import RunLimits
from codeleaf.services.execution.infrastructure.sandbox.java import protocol, seccomp_exec, shims, teavm
from codeleaf.services.execution.infrastructure.sandbox.java.protocol import TIMEOUT, BatchSession, b64

FILES = {"Main.java": "public class Main {\n  int x = ;\n}"}
LIMITS = RunLimits(run_timeout=2, compile_timeout=5, output_limit=4096)


class ScriptedChannel:
    def __init__(self, *lines: str | None, exit_code: int = 0) -> None:
        self.lines = list(lines)
        self.killed = False
        self.code = exit_code

    def read(self, timeout: float) -> str | None:
        return self.lines.pop(0) if self.lines else None

    def kill(self) -> None:
        self.killed = True

    def exit_code(self) -> int:
        return self.code


def session(channel: ScriptedChannel, size: int = 2) -> BatchSession:
    return BatchSession(channel, FILES, size, LIMITS, total=size)


def test_request_encoding() -> None:
    text = protocol.encode_request({"Main.java": "x"}, ["1", ""], LIMITS, trusted=True)
    assert text.splitlines() == ["REQ", "TRUSTED", f"FILE Main.java {b64('x')}", "TIMEOUT 2000", "LIMIT 4096",
                                 f"STDIN {b64('1')}", "STDIN ", "END"]


def test_cases_and_done() -> None:
    outcome = session(ScriptedChannel(
        "STAGE compile", "COMPILED Main", "STAGE run 0", f"CASE 0 0 - {b64('42')} ",
        "STAGE run 1", f"CASE 1 1 L {b64('x')} {b64('boom')}", "DONE")).read()

    assert outcome.healthy and outcome.resume_from is None
    assert outcome.cases[0].stdout == "42" and outcome.cases[0].ok
    assert outcome.cases[1].exit_code == 1 and "Output limit" in outcome.cases[1].stderr


def test_unknown_message_kinds_are_ignored() -> None:
    outcome = session(ScriptedChannel("HELLO there", "", "COMPILED Main", f"CASE 0 0 - {b64('ok')} ",
                                      "NOISE", "DONE"), size=1).read()
    assert outcome.healthy and outcome.cases[0].stdout == "ok" and outcome.resume_from is None


def test_time_limit_case_resumes_on_a_fresh_server() -> None:
    outcome = session(ScriptedChannel("COMPILED Main", f"CASE 0 124 T {b64('')} ", "DONE recycle"), size=3).read()
    assert outcome.cases[0].status is CaseStatus.TIMEOUT
    assert outcome.resume_from == 1 and not outcome.healthy


def test_silent_server_is_killed_and_case_timed_out() -> None:
    channel = ScriptedChannel("COMPILED Main", TIMEOUT)
    outcome = session(channel).read()
    assert channel.killed and outcome.cases[0].status is CaseStatus.TIMEOUT and outcome.resume_from == 1


def test_system_exit_takes_the_process_status() -> None:
    outcome = session(ScriptedChannel("COMPILED Main", f"EXITED 0 - {b64('bye')} ", exit_code=3)).read()
    assert outcome.cases[0].exit_code == 3 and outcome.cases[0].stdout == "bye" and outcome.resume_from == 1


def test_crash_is_a_runtime_error() -> None:
    outcome = session(ScriptedChannel("COMPILED Main", None, exit_code=134)).read()
    assert outcome.cases[0].status is CaseStatus.RUNTIME_ERROR and "stopped unexpectedly" in outcome.cases[0].stderr


def test_compile_error_is_formatted_with_a_caret() -> None:
    outcome = session(ScriptedChannel(f"DIAG ERROR 2 11 Main.java {b64('illegal start of expression')}",
                                      "COMPILE_ERROR", "DONE")).read()
    assert outcome.healthy
    assert outcome.compile_error.splitlines() == ["Main.java:2: error: illegal start of expression", "  int x = ;",
                                                  "          ^", "1 error"]


def test_unbundled_module_and_verifier_refusal_are_typed() -> None:
    missing = session(ScriptedChannel(f"DIAG ERROR 1 1 Main.java {b64('package java.sql does not exist')}",
                                      "COMPILE_ERROR", "DONE")).read()
    refused = session(ScriptedChannel(f"RESTRICTED {b64('Main uses java.net.Socket')}", "DONE")).read()
    assert isinstance(missing.error, Unsupported) and "java.sql" in missing.error.feature
    assert isinstance(refused.error, Restricted) and refused.healthy


# TeaVM --------------------------------------------------------------------------
def test_teavm_rewrites_console_classes_without_touching_strings() -> None:
    source = ('import java.util.Scanner;\npublic class Main { public static void main(String[] a) {\n'
              '  Scanner s = new Scanner(System.in); System.out.printf("%d Scanner", s.nextInt()); System.exit(2); } }')
    prepared = shims.prepare(source, "Main")
    main = prepared.files["Main.java"]
    assert prepared.main_file == "Main.java" and shims.LAUNCHER + ".java" in prepared.files
    assert "CodeLeafScanner s = new CodeLeafScanner" in main and '"%d Scanner"' in main
    assert "CodeLeafFormat.printf(" in main and "CodeLeafSystem.exit(2)" in main
    assert main.count("\n") == source.count("\n")  # line numbers preserved


@pytest.mark.parametrize(("source", "expected", "used"), [
    ("java.util.Scanner s;", "CodeLeafScanner s;", {"CodeLeafScanner"}),
    ("System.err.printf(\"%n\");", "CodeLeafFormat.eprintf(\"%n\");", {"CodeLeafFormat"}),
    ("System.out.format(\"a\");", "CodeLeafFormat.printf(\"a\");", {"CodeLeafFormat"}),
    ("String.format(\"%d\", 1);", "CodeLeafFormat.format(\"%d\", 1);", {"CodeLeafFormat"}),
    ("import java.util.List;\nobj.Scanner = 1; x.System.exit(1);",
     "import java.util.List;\nobj.Scanner = 1; x.System.exit(1);", set()),
    ("import java.io.PrintWriter;\nPrintWriter w;", " \nCodeLeafPrintWriter w;", {"CodeLeafPrintWriter"}),
])
def test_teavm_rewrite_rules(source: str, expected: str, used: set) -> None:
    assert shims.rewrite(source) == (expected, used)


@pytest.mark.parametrize("source, feature", [
    ("package a.b;\npublic class Main {}", "package"),
    ("public class Main { native void f(); }", "interop"),
    ("public class Main { String s = \"\\u0041\"; }", "Unicode"),
    ("public class CodeLeafScanner {}", "reserved"),
])
def test_teavm_refuses_what_it_cannot_run(source: str, feature: str) -> None:
    with pytest.raises(Unsupported, match=feature):
        shims.prepare(source, "Main" if "Main" in source else "CodeLeafScanner")


def test_teavm_case_mapping() -> None:
    assert teavm.case_from_message({"stdout": "1", "stderr": "", "exitCode": 0}).ok
    assert "Output limit" in teavm.case_from_message({"stdout": "1", "limited": True}).stderr
    with pytest.raises(Unsupported):
        teavm.case_from_message({"failure": "RuntimeError: unreachable"})
    with pytest.raises(Unsupported):
        teavm.case_from_message({"unsupported": "format: %e"})


# seccomp ------------------------------------------------------------------------
@pytest.mark.parametrize("arch", ["x86_64", "aarch64"])
def test_seccomp_filter_assembles(arch: str) -> None:
    program = seccomp_exec.build_filter(arch, 1234)
    assert program and len(program) % 8 == 0
