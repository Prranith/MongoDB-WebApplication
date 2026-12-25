"""The service as the platform wires it, plus the code-running helpers exam uses."""

from __future__ import annotations

import mongomock
import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.common.config import AppSettings, Env
from codeleaf.common.errors import ServiceUnavailable, ValidationFailed
from codeleaf.common.events import RecordingEventBus
from codeleaf.common.kernel import Container, ModuleGraphError, ModuleLoader, ServiceContext
from codeleaf.common.persistence.mongo import MongoProvider
from codeleaf.app.testing import fakes_module
from codeleaf.contracts.assessment import (
    Answer,
    CodeTemplate,
    CodingKey,
    GradableQuestion,
    Grader,
    McqKey,
    QueryKey,
    QuestionType,
    TemplateType,
    Verdict,
)
from codeleaf.contracts.assessment import (
    TestCase as Case,
)
from codeleaf.contracts.execution import CaseStatus, CodeExecutor, Language
from codeleaf.contracts.query_engines import MongoQueryEngine
from codeleaf.services.grading.application.registry import QuestionGraderRegistry
from codeleaf.services.grading.module import Module
from codeleaf.services.grading.tests.fakes import FakeExecutor, FakeMongoEngine, ok

KEY = CodingKey(
    test_cases=(Case("1", "1"),),
    allowed_languages=(Language.PYTHON, Language.JAVA),
    template_type=TemplateType.SOLVE_FUNCTION,
    templates={
        Language.PYTHON: CodeTemplate(driver_code="print(f(input()))", editorial_code="def f(x):\n    return x"),
        Language.JAVA: CodeTemplate(driver_code="public class Main { public static void main(String[] a) {} }"),
    },
)
MONGO_QUESTION = GradableQuestion(id="m", type=QuestionType.MONGO_QUERY, marks=2,
                                  query=QueryKey(dataset_names=("c",), expected_documents=({"a": 1},)))


class _Platform:
    """Registers the grading module and fake providers the way the platform does.

    ``Harness(services=["grading"], fakes=...)`` cannot be used yet: the
    platform's ``ModuleLoader.load`` checks required contracts before the
    fakes module is added, so any service with a required contract fails.
    """

    def __init__(self, fakes: dict) -> None:
        self.container = Container()
        ctx = ServiceContext(settings=AppSettings(environment="test", secret_key="t"), env=Env({}),
                             container=self.container, events=RecordingEventBus(), clock=FrozenClock(),
                             mongo=MongoProvider(client=mongomock.MongoClient()), rate_limiter=None)
        for module in ModuleLoader.order([fakes_module(fakes), Module()]):
            module.register(ctx)



def test_the_platform_provides_a_grader_backed_by_the_executor() -> None:
    executor = FakeExecutor([ok("1")])
    harness = _Platform({CodeExecutor: executor})
    grader = harness.container.resolve(Grader)

    question = GradableQuestion(id="q", type=QuestionType.CODING, marks=3, coding=KEY)
    result = grader.grade(question, Answer(code="def f(x):\n    return x", language=Language.PYTHON))

    assert result.verdict is Verdict.ACCEPTED and result.score == 3.0
    mcq = GradableQuestion(id="m", type=QuestionType.MCQ, marks=1, mcq=McqKey(frozenset({"0"})))
    assert grader.grade(mcq, Answer(selected_options=("0",))).correct


def test_grading_needs_an_executor() -> None:
    with pytest.raises(ModuleGraphError):
        ModuleLoader.order([Module()])


def test_query_engines_are_optional_and_resolved_when_grading() -> None:
    without = _Platform({CodeExecutor: FakeExecutor()}).container.resolve(Grader)
    with pytest.raises(ServiceUnavailable):
        without.grade(MONGO_QUESTION, Answer(query="db.c.find()"), datasets={"c": [{"a": 1}]})

    harness = _Platform({CodeExecutor: FakeExecutor(), MongoQueryEngine: FakeMongoEngine([{"a": 1.0}])})
    result = harness.container.resolve(Grader).grade(MONGO_QUESTION, Answer(query="db.c.find()"),
                                                     datasets={"c": [{"a": 1}]})
    assert result.verdict is Verdict.ACCEPTED


def test_run_code_merges_the_driver_and_returns_raw_results() -> None:
    executor = FakeExecutor([ok("a"), ok("b")])
    grader = _Platform({CodeExecutor: executor}).container.resolve(Grader)

    results = grader.run_code(KEY, Language.PYTHON, "def f(x):\n    return x", ["a", "b"])

    assert [r.stdout for r in results] == ["a", "b"]
    assert executor.requests[0].source.endswith("\n\nprint(f(input()))")
    assert executor.requests[0].stdins == ("a", "b")
    assert grader.run_code(KEY, Language.PYTHON, "x", []) == [] and len(executor.requests) == 1


def test_run_code_refuses_a_language_the_question_does_not_allow() -> None:
    grader = _Platform({CodeExecutor: FakeExecutor()}).container.resolve(Grader)

    with pytest.raises(ValidationFailed):
        grader.run_code(KEY, Language.C, "int main(){}", ["1"])


def test_run_code_pads_missing_results() -> None:
    grader = _Platform({CodeExecutor: FakeExecutor([ok("a")])}).container.resolve(Grader)

    results = grader.run_code(KEY, Language.PYTHON, "x", ["1", "2"])

    assert [r.status for r in results] == [CaseStatus.OK, CaseStatus.UNAVAILABLE]


def test_expected_outputs_run_the_editorial_merged_with_the_driver() -> None:
    executor = FakeExecutor([ok("7")])
    grader = _Platform({CodeExecutor: executor}).container.resolve(Grader)

    explicit = grader.expected_outputs(KEY, Language.JAVA, "class Solution {}", ["7"])
    assert explicit[0].stdout == "7"
    assert executor.requests[0].source.startswith("class Solution {}\n\npublic class Main")

    grader.expected_outputs(KEY, Language.PYTHON, "", ["7"])  # falls back to the template's editorial
    assert executor.requests[1].source == "def f(x):\n    return x\n\nprint(f(input()))"


def test_registry_rejects_duplicates_and_unknown_types() -> None:
    class Fake:
        question_type = QuestionType.MCQ

    registry = QuestionGraderRegistry([Fake()])
    with pytest.raises(ValueError):
        registry.register(Fake())
    with pytest.raises(ValidationFailed):
        registry.for_type(QuestionType.CODING)
