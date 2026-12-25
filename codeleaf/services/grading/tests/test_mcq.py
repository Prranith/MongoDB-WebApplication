from __future__ import annotations

import pytest

from codeleaf.common.errors import ValidationFailed
from codeleaf.contracts.assessment import Answer, GradableQuestion, McqKey, QuestionType, Verdict
from codeleaf.services.grading.module import build_grader
from codeleaf.services.grading.tests.fakes import FakeExecutor


def _question(correct, *, multi=False, partial=False, marks=4.0) -> GradableQuestion:
    return GradableQuestion(id="q1", type=QuestionType.MCQ, marks=marks,
                            mcq=McqKey(frozenset(correct), multi_select=multi, partial_credit=partial))


@pytest.fixture
def grader():
    return build_grader(FakeExecutor())


def test_single_choice_is_correct_only_for_the_key(grader) -> None:
    question = _question({"2"})

    right = grader.grade(question, Answer(selected_options=("2",)))
    wrong = grader.grade(question, Answer(selected_options=("1",)))
    two_picks = grader.grade(question, Answer(selected_options=("2", "1")))
    nothing = grader.grade(question, Answer())

    assert (right.score, right.verdict, right.max_score, right.correct) == (4.0, Verdict.ACCEPTED, 4.0, True)
    assert (wrong.score, wrong.verdict) == (0.0, Verdict.WRONG_ANSWER)
    assert two_picks.score == 0.0 and nothing.score == 0.0


def test_multi_select_needs_the_exact_set_without_partial_credit(grader) -> None:
    question = _question({"a", "b"}, multi=True)

    assert grader.grade(question, Answer(selected_options=("b", "a"))).verdict is Verdict.ACCEPTED
    assert grader.grade(question, Answer(selected_options=("a",))).score == 0.0


def test_partial_credit_is_proportional_and_rounded_to_two_places(grader) -> None:
    question = _question({"a", "b", "c"}, multi=True, partial=True, marks=10)

    one = grader.grade(question, Answer(selected_options=("a",)))
    two = grader.grade(question, Answer(selected_options=("a", "c")))
    all_three = grader.grade(question, Answer(selected_options=("a", "b", "c")))

    assert (one.score, one.verdict) == (3.33, Verdict.PARTIAL)
    assert (two.score, two.verdict) == (6.67, Verdict.PARTIAL)
    assert (all_three.score, all_three.verdict) == (10.0, Verdict.ACCEPTED)


def test_any_wrong_pick_scores_zero_even_with_partial_credit(grader) -> None:
    question = _question({"a", "b"}, multi=True, partial=True)

    result = grader.grade(question, Answer(selected_options=("a", "z")))

    assert (result.score, result.verdict) == (0.0, Verdict.WRONG_ANSWER)


def test_marks_come_from_the_question(grader) -> None:
    assert grader.grade(_question({"1"}, marks=7.5), Answer(selected_options=("1",))).score == 7.5


def test_a_question_without_its_key_is_rejected(grader) -> None:
    with pytest.raises(ValidationFailed):
        grader.grade(GradableQuestion(id="q", type=QuestionType.MCQ, marks=1), Answer(selected_options=("1",)))
