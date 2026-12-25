"""``contracts.assessment.Grader`` is the union of two role protocols (ISP)."""

from __future__ import annotations

import inspect

from codeleaf.contracts.assessment import AnswerGrader, Grader, SandboxRunner
from codeleaf.services.grading.application.grader import GradingService


def _members(protocol: type) -> set[str]:
    return {name for name, _ in inspect.getmembers(protocol, inspect.isfunction) if not name.startswith("_")}


def test_grader_is_exactly_the_union_of_its_roles() -> None:
    assert _members(AnswerGrader) == {"grade"}
    assert _members(SandboxRunner) == {"run_code", "outputs_match", "expected_outputs"}
    assert _members(Grader) == _members(AnswerGrader) | _members(SandboxRunner)
    assert AnswerGrader in Grader.__mro__ and SandboxRunner in Grader.__mro__


def test_the_grading_facade_implements_every_role() -> None:
    for name in _members(Grader):
        assert callable(getattr(GradingService, name, None)), name
