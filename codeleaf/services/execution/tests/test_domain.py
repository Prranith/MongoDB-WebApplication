from __future__ import annotations

import pytest

from codeleaf.contracts.execution import CaseResult, CaseStatus, Language
from codeleaf.services.execution.domain import java_naming, results
from codeleaf.services.execution.domain.budget import BatchBudget
from codeleaf.services.execution.domain.errors import (
    InputTooLarge,
    Restricted,
    RuntimeUnavailable,
    UnavailableReason,
    Unsupported,
)
from codeleaf.services.execution.domain.model import PrewarmMode, PrewarmPolicy


class FakeTime:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


# Java naming --------------------------------------------------------------
@pytest.mark.parametrize("source, expected", [
    ("public class Solution { public static void main(String[] a) {} }", "Solution"),
    ("public final class Answer {}", "Answer"),
    ("public record Point(int x, int y) {}", "Point"),
    ("public sealed interface Shape permits A {}", "Shape"),
    ("// public class Commented {}\n/* public class Block {} */\nclass Main {}", None),
    ('class Main { String s = "public class Fake {}"; }', None),
    ("class Outer { public class Inner {} }\npublic class Real {}", "Real"),
    ("class Outer { public static class Nested {} }", None),
])
def test_public_type_only_counts_real_top_level_declarations(source: str, expected: str | None) -> None:
    assert java_naming.public_type(source) == expected


def test_entry_class_prefers_public_then_filename_then_main() -> None:
    two = "class Helper {}\nclass Runner { public static void main(String[] args) {} }"
    assert java_naming.entry_class(two) == "Runner"
    assert java_naming.entry_class(two, "Helper.java") == "Helper"
    assert java_naming.entry_class(two, "main.java") == "Runner"
    assert java_naming.entry_class("public class P {} class Q { static public void main(String[] a){} }") == "P"
    assert java_naming.entry_class("int x;") == ""


def test_main_file_name_follows_the_public_type() -> None:
    assert java_naming.main_file_name("public class Solution {}", "main.java") == "Solution.java"
    assert java_naming.main_file_name("class A { public static void main(String[] a){} }") == "A.java"
    assert java_naming.main_file_name("") == "Main.java"


@pytest.mark.parametrize("filename, problem", [
    ("Solution.java", None),
    ("", "must be run from a .java file"),
    ("solution.py", "must be run from a .java file"),
    ("1bad.java", "Invalid Java filename"),
    ("Main.java", "Java filename/class mismatch: Solution must be saved as Solution.java"),
])
def test_filename_rule(filename: str, problem: str | None) -> None:
    found = java_naming.filename_problem("public class Solution { public static void main(String[] a) {} }", filename)
    assert (found is None) if problem is None else (problem in found)


def test_filename_rule_without_any_class() -> None:
    assert "No Java class" in java_naming.filename_problem("int x;", "Main.java")


# Budget ---------------------------------------------------------------------
def test_budget_marks_cases_after_the_deadline_not_run() -> None:
    clock = FakeTime()
    budget = BatchBudget(10, now=clock)

    def run_one(index: int, stdin: str) -> CaseResult:
        clock.now += 6
        return CaseResult(status=CaseStatus.OK, stdout=stdin)

    out = budget.run_cases(["a", "b", "c", "d"], run_one, engine="e")

    assert [r.status for r in out] == [CaseStatus.OK, CaseStatus.OK, CaseStatus.NOT_RUN, CaseStatus.NOT_RUN]
    assert out[2].exit_code == results.TIMEOUT_EXIT and out[2].engine == "e"
    assert budget.exhausted() and budget.remaining() == 0


def test_budget_fill_not_run() -> None:
    slots: list[CaseResult | None] = [CaseResult(status=CaseStatus.OK), None, None]
    BatchBudget(1, now=FakeTime()).fill_not_run(slots, [1, 2], engine="e")
    assert [s.status for s in slots] == [CaseStatus.OK, CaseStatus.NOT_RUN, CaseStatus.NOT_RUN]


# Result mapping -------------------------------------------------------------
def test_from_run_classifies_timeout_trap_and_completion() -> None:
    timeout = results.from_run(results.RawRun("partial", "", 0, timed_out=True), engine="e", timeout=2)
    assert (timeout.status, timeout.exit_code) == (CaseStatus.TIMEOUT, 124)
    assert "longer than 2 seconds" in timeout.stderr and timeout.stdout == "partial"

    trap = results.from_run(results.RawRun("", "err", 134, trap="stack overflow"), engine="e", timeout=2)
    assert trap.status is CaseStatus.RUNTIME_ERROR and trap.stderr == "err\nRuntime error: stack overflow."

    custom = results.from_run(results.RawRun("", "", 134, trap="stack overflow"), engine="e", timeout=2,
                              trap_note="RecursionError")
    assert custom.stderr == "RecursionError"

    exited = results.from_run(results.RawRun("out", "", 3, truncated=True, duration_ms=7), engine="e", timeout=2)
    assert (exited.status, exited.exit_code, exited.duration_ms) == (CaseStatus.OK, 3, 7)
    assert "Output limit exceeded" in exited.stderr and not exited.ok

    crashed = results.from_run(results.RawRun("", "", 0, crashed=True), engine="e", timeout=2)
    assert crashed.status is CaseStatus.RUNTIME_ERROR and crashed.exit_code == 134


@pytest.mark.parametrize("error, status, text", [
    (RuntimeUnavailable(UnavailableReason.WARMING_UP), CaseStatus.UNAVAILABLE, "still starting up"),
    (RuntimeUnavailable(UnavailableReason.DISABLED), CaseStatus.UNAVAILABLE, "turned off"),
    (RuntimeUnavailable(UnavailableReason.BUSY), CaseStatus.UNAVAILABLE, "busy"),
    (RuntimeUnavailable(UnavailableReason.MISSING_DEPENDENCY, "wasmtime is not installed"), CaseStatus.UNAVAILABLE,
     "wasmtime is not installed"),
    (Unsupported("C++ exceptions"), CaseStatus.UNSUPPORTED, "does not support: C++ exceptions"),
    (Restricted("java.net.Socket"), CaseStatus.RESTRICTED, "not allowed in the sandbox: java.net.Socket"),
    (InputTooLarge("Too big."), CaseStatus.UNSUPPORTED, "Too big."),
])
def test_errors_map_to_typed_results(error, status: CaseStatus, text: str) -> None:
    result = results.from_error(error, label="Python", engine="e")
    assert result.status is status and text in result.stderr and result.exit_code == 1


# Prewarm policy ---------------------------------------------------------------
@pytest.mark.parametrize("raw, mode, languages", [
    ("auto", PrewarmMode.AUTO, ()),
    ("", PrewarmMode.NONE, ()),
    ("none", PrewarmMode.NONE, ()),
    ("all", PrewarmMode.EXPLICIT, tuple(Language)),
    ("python, java,c++,bogus", PrewarmMode.EXPLICIT, (Language.PYTHON, Language.JAVA, Language.CPP)),
    ("bogus", PrewarmMode.NONE, ()),
])
def test_prewarm_policy_parse(raw: str, mode: PrewarmMode, languages: tuple) -> None:
    policy = PrewarmPolicy.parse(raw)
    assert policy.mode is mode and policy.languages == languages


def test_all_really_includes_java() -> None:
    assert Language.JAVA in PrewarmPolicy.parse("all").languages
