from __future__ import annotations

import pytest

from codeleaf.common.errors import ValidationFailed
from codeleaf.contracts.assessment import (
    Answer,
    CodeTemplate,
    CodingKey,
    GradableQuestion,
    GradingOptions,
    QuestionType,
    TemplateType,
    Verdict,
)
from codeleaf.contracts.assessment import (
    TestCase as Case,
)
from codeleaf.contracts.execution import CaseResult, CaseStatus, Language
from codeleaf.services.grading.domain.disclosure import ECHO_PLACEHOLDER
from codeleaf.services.grading.module import build_grader
from codeleaf.services.grading.tests.fakes import FakeExecutor, ok

CASES = (
    Case("1 2", "3", is_sample=True),
    Case("2 2", "4", is_sample=True),
    Case("SECRET-IN-1", "hidden-expected-aaaa"),
    Case("SECRET-IN-2", "hidden-expected-bbbb"),
)
REVEAL = GradingOptions(reveal_first_hidden_failure=True)


def _question(cases=CASES, *, marks=10.0, languages=(Language.PYTHON,), template=TemplateType.SCRATCH,
              templates=None) -> GradableQuestion:
    return GradableQuestion(id="q1", type=QuestionType.CODING, marks=marks, coding=CodingKey(
        test_cases=cases, allowed_languages=languages, template_type=template, templates=templates or {}))


def _grade(results, question=None, *, language=Language.PYTHON, code="x", options=None):
    executor = FakeExecutor(results)
    result = build_grader(executor).grade(question or _question(), Answer(code=code, language=language),
                                          options=options or GradingOptions())
    return result, executor


def _failed(status: CaseStatus, stderr: str = "", exit_code: int = 1) -> CaseResult:
    return CaseResult(status=status, stderr=stderr, exit_code=exit_code)


def test_all_cases_run_in_one_batch_and_full_marks_when_all_pass() -> None:
    result, executor = _grade([ok("3\n"), ok("4"), ok("hidden-expected-aaaa"), ok("hidden-expected-bbbb\n\n")])

    assert len(executor.requests) == 1
    assert executor.requests[0].stdins == ("1 2", "2 2", "SECRET-IN-1", "SECRET-IN-2")
    assert (result.verdict, result.score, result.max_score, result.passed, result.total) == (
        Verdict.ACCEPTED, 10.0, 10.0, 4, 4)


def test_score_is_proportional_and_the_first_failing_case_decides_the_verdict() -> None:
    results = [ok("3"), ok("5"), ok("hidden-expected-aaaa"), _failed(CaseStatus.RUNTIME_ERROR, "Traceback: boom")]
    result, _ = _grade(results, _question(marks=9))

    assert (result.passed, result.score, result.verdict, result.correct) == (2, 4.5, Verdict.WRONG_ANSWER, False)
    assert [case.verdict for case in result.cases] == [
        Verdict.ACCEPTED, Verdict.WRONG_ANSWER, Verdict.ACCEPTED, Verdict.RUNTIME_ERROR]


def test_score_rounds_to_two_places() -> None:
    cases = (Case("a", "a"), Case("b", "b"), Case("c", "c"))
    result, _ = _grade([ok("a"), ok("no"), ok("no")], _question(cases, marks=10))

    assert result.score == 3.33


def test_sample_cases_show_data_and_hidden_cases_only_verdicts() -> None:
    results = [ok("3", 7), ok("5", 9), ok("leak-me", 30), ok("hidden-expected-bbbb", 4)]
    result, _ = _grade(results)

    sample = result.cases[1]
    assert (sample.hidden, sample.input, sample.expected_output, sample.actual_output) == (False, "2 2", "4", "5")
    for hidden in result.cases[2:]:
        assert hidden.hidden
        assert (hidden.input, hidden.expected_output, hidden.actual_output) == (None, None, None)
    assert result.runtime_ms == 30
    assert "SECRET-IN" not in repr(result) and "hidden-expected" not in repr(result) and "leak-me" not in repr(result)


def test_a_case_needs_a_clean_exit_as_well_as_matching_output() -> None:
    cases = (Case("", "1", is_sample=True),)
    result, _ = _grade([CaseResult(status=CaseStatus.OK, stdout="1", exit_code=3)], _question(cases))

    assert result.verdict is Verdict.RUNTIME_ERROR and result.score == 0.0


@pytest.mark.parametrize("results, expected", [
    # A compile error anywhere wins over everything else.
    ([ok("3"), _failed(CaseStatus.TIMEOUT), _failed(CaseStatus.COMPILE_ERROR, "error: ';' expected"), ok("x")],
     Verdict.COMPILATION_ERROR),
    ([ok("3"), _failed(CaseStatus.RUNTIME_ERROR), _failed(CaseStatus.RESTRICTED, "socket is not allowed"), ok("x")],
     Verdict.RESTRICTED),
    ([ok("3"), ok("wrong"), _failed(CaseStatus.UNAVAILABLE, "warming up"), ok("x")], Verdict.UNAVAILABLE),
    ([ok("3"), _failed(CaseStatus.UNSUPPORTED), ok("x"), ok("x")], Verdict.RESTRICTED),
    ([ok("3"), _failed(CaseStatus.TIMEOUT), _failed(CaseStatus.RUNTIME_ERROR), ok("x")], Verdict.TIME_LIMIT_EXCEEDED),
    ([ok("3"), _failed(CaseStatus.NOT_RUN), ok("x"), ok("x")], Verdict.TIME_LIMIT_EXCEEDED),
    ([ok("3"), _failed(CaseStatus.OK, "Time limit exceeded", 124), ok("x"), ok("x")], Verdict.TIME_LIMIT_EXCEEDED),
    ([ok("3"), ok("4"), _failed(CaseStatus.RUNTIME_ERROR), ok("wrong")], Verdict.RUNTIME_ERROR),
    ([ok("3"), ok("4"), ok("wrong"), _failed(CaseStatus.RUNTIME_ERROR)], Verdict.WRONG_ANSWER),
])
def test_verdict_precedence(results, expected) -> None:
    assert _grade(results)[0].verdict is expected


def test_compile_error_text_is_reported_once_even_if_only_hidden_cases_failed() -> None:
    error = "Main.java:3: error: ';' expected"
    cases = (Case("1", "1", is_sample=True), Case("2", "2"))
    question = _question(cases, languages=(Language.JAVA,))
    result, _ = _grade([_failed(CaseStatus.COMPILE_ERROR, error)] * 2, question, language=Language.JAVA)

    assert result.verdict is Verdict.COMPILATION_ERROR and result.error == error
    assert {case.verdict for case in result.cases} == {Verdict.COMPILATION_ERROR}


def test_a_runtime_error_from_a_hidden_case_is_never_quoted() -> None:
    hidden_only = (Case("z", "z"),)
    result, _ = _grade([_failed(CaseStatus.RUNTIME_ERROR, "ValueError: HIDDEN-IN-1")], _question(hidden_only))
    assert result.verdict is Verdict.RUNTIME_ERROR and result.error == ""

    with_sample = (Case("a", "a", is_sample=True), Case("b", "b"))
    leaky = [_failed(CaseStatus.RUNTIME_ERROR, "ValueError: on sample")] * 2
    assert _grade(leaky, _question(with_sample))[0].error == "ValueError: on sample"


def test_language_must_be_allowed() -> None:
    with pytest.raises(ValidationFailed):
        _grade([ok("3")], _question(languages=(Language.PYTHON,)), language=Language.JAVA)
    with pytest.raises(ValidationFailed):
        _grade([ok("3")], language=None)


def test_no_reveal_unless_requested() -> None:
    result, _ = _grade([ok("3"), ok("4"), ok("wrong-one"), ok("wrong-two")])

    assert result.revealed is None


def test_reveal_shows_the_first_failed_hidden_case_clipped_and_never_the_input() -> None:
    result, _ = _grade([ok("3"), ok("4"), ok("wrong-one\n"), ok("wrong-two")], options=REVEAL)

    assert result.revealed is not None
    assert (result.revealed.index, result.revealed.expected_output, result.revealed.actual_output) == (
        2, "hidden-expected-aaaa", "wrong-one")
    assert result.revealed.input == ""
    assert "SECRET-IN" not in repr(result)


def test_reveal_skips_hidden_cases_that_failed_without_a_wrong_answer() -> None:
    results = [ok("3"), ok("4"), _failed(CaseStatus.RUNTIME_ERROR, "boom"), ok("wrong-two")]
    result, _ = _grade(results, options=REVEAL)

    assert result.revealed.index == 3 and result.revealed.expected_output == "hidden-expected-bbbb"


def test_nothing_is_revealed_when_no_hidden_case_has_a_wrong_answer() -> None:
    result, _ = _grade([ok("wrong"), ok("4"), ok("hidden-expected-aaaa"), ok("hidden-expected-bbbb")], options=REVEAL)

    assert result.revealed is None  # the exam refunds the reveal budget


def test_reveal_is_clipped_to_five_lines_and_two_hundred_characters() -> None:
    long_expected = "\n".join(f"line {i}" for i in range(20))
    cases = (Case("in", long_expected),)
    result, _ = _grade([ok("x" * 5000)], _question(cases), options=REVEAL)

    assert result.revealed.expected_output == "\n".join(f"line {i}" for i in range(5))
    assert result.revealed.actual_output == "x" * 200


def test_reveal_withholds_output_that_repeats_the_hidden_input() -> None:
    result, _ = _grade([ok("3"), ok("4"), ok("SECRET-IN-1\n"), ok("wrong")], options=REVEAL)

    assert result.revealed.actual_output == ECHO_PLACEHOLDER
    assert result.revealed.expected_output == "hidden-expected-aaaa"
    assert "SECRET-IN" not in repr(result)


def test_solve_function_questions_merge_the_driver_for_the_language() -> None:
    templates = {Language.PYTHON: CodeTemplate(driver_code="print(add(*map(int, input().split())))")}
    question = _question((Case("1 2", "3"),), template=TemplateType.SOLVE_FUNCTION, templates=templates)
    _, executor = _grade([ok("3")], question, code="def add(a, b):\n    return a + b")

    assert executor.requests[0].source == "def add(a, b):\n    return a + b\n\nprint(add(*map(int, input().split())))"


def test_scratch_questions_run_the_code_as_written() -> None:
    templates = {Language.PYTHON: CodeTemplate(driver_code="DRIVER")}
    _, executor = _grade([ok("3"), ok("4"), ok("a"), ok("b")], _question(templates=templates), code="print(3)")

    assert executor.requests[0].source == "print(3)"


def test_missing_executor_results_count_as_unavailable() -> None:
    result, _ = _grade([ok("3")])

    assert result.total == 4 and result.passed == 1 and result.verdict is Verdict.UNAVAILABLE


def test_a_question_without_test_cases_awards_its_marks() -> None:
    result, executor = _grade([], _question(()))

    assert (result.score, result.verdict) == (10.0, Verdict.ACCEPTED) and executor.requests == []
