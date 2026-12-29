"""The ``exam.run`` / ``exam.grade`` codecs: round trips, and the wire format the producers emit is unchanged."""

from __future__ import annotations

import pytest

from codeleaf.common.clock import iso
from codeleaf.contracts.jobs import JobContext, JobRejected
from codeleaf.services.exam.application.payloads import GradeJobPayload, RunJobPayload, RunOp
from codeleaf.services.exam.application.run_jobs import RunJobHandler
from codeleaf.services.exam.tests.conftest import CODING, ECHO, RIGHT, ExamWorld


@pytest.mark.parametrize("payload", [
    RunJobPayload(RunOp.SAMPLES, "r1", "python", "print(1)", question_id="q2"),
    RunJobPayload(RunOp.CUSTOM, "r1", "python", "print(1)", ("1", "2"), question_id="q2"),
    RunJobPayload(RunOp.EXPECTED, "r1", "python", "print(1)", ("1",), template_type="scratch", driver_code="d"),
])
def test_run_payload_round_trips(payload: RunJobPayload) -> None:
    assert RunJobPayload.from_payload(payload.to_payload()) == payload


def test_run_payload_keys_per_op() -> None:
    samples = RunJobPayload(RunOp.SAMPLES, "r1", "python", "c", question_id="q2").to_payload()
    assert samples == {"op": "samples", "roomId": "r1", "questionId": "q2", "language": "python", "code": "c",
                       "stdins": []}
    expected = RunJobPayload(RunOp.EXPECTED, "r1", "python", "c", ("1",), template_type="scratch").to_payload()
    assert expected == {"op": "expected", "roomId": "r1", "language": "python", "code": "c",
                        "templateType": "scratch", "driverCode": "", "stdins": ["1"]}
    assert list(expected) == ["op", "roomId", "language", "code", "templateType", "driverCode", "stdins"]


def test_a_missing_driver_code_defaults_to_empty() -> None:
    data = {"op": "expected", "roomId": "r1", "language": "python", "code": "c", "templateType": "scratch",
            "driverCode": None, "stdins": []}
    assert RunJobPayload.from_payload(data).driver_code == ""


def test_grade_payload_round_trips_with_the_same_keys() -> None:
    payload = GradeJobPayload("r1", "s1", "q1", {"selectedOptions": [1]}, True)
    wire = payload.to_payload()
    assert wire == {"roomId": "r1", "studentId": "s1", "questionId": "q1", "answer": {"selectedOptions": [1]},
                    "dryRun": True}
    assert GradeJobPayload.from_payload(wire) == payload
    assert GradeJobPayload.from_payload({"roomId": "r1", "studentId": "s1", "questionId": "q1"}).dry_run is False


@pytest.mark.parametrize("op", [None, "debug", ""])
def test_an_unknown_run_kind_is_rejected_before_parsing(op: str | None) -> None:
    handler = RunJobHandler(exams=None, grader=None)   # type: ignore[arg-type]
    with pytest.raises(JobRejected) as caught:
        handler.handle(JobContext("j1", "exam.run", {"op": op}, "owner", 1))
    assert (caught.value.code, caught.value.message, caught.value.status) == ("UNKNOWN_RUN", "Unknown run kind", 400)


def test_runs_emit_the_same_payloads_as_before(world: ExamWorld) -> None:
    world.live_exam(CODING)
    student, _ = world.join()
    student.post(world.url("/runs"), json={"questionId": "q2", "language": "python", "code": "x"})
    student.post(world.url("/runs"), json={"questionId": "q2", "language": "python", "code": "x", "mode": "custom",
                                           "stdins": ["7"]})
    world.mentor.post(world.url("/test-case-outputs"), json={"language": "python", "editorialCode": "e",
                                                              "inputs": ["1"]})
    samples, custom, expected = (spec.payload for spec in world.jobs.specs[-3:])
    assert samples == {"op": "samples", "roomId": world.room, "questionId": "q2", "language": "python", "code": "x",
                       "stdins": []}
    assert custom == {"op": "custom", "roomId": world.room, "questionId": "q2", "language": "python", "code": "x",
                      "stdins": ["7"]}
    assert expected == {"op": "expected", "roomId": world.room, "language": "python", "code": "e",
                        "templateType": "scratch", "driverCode": "", "stdins": ["1"]}


def test_submissions_say_when_the_answer_was_handed_in(world: ExamWorld) -> None:
    world.live_exam(ECHO)
    student, sid = world.join()
    student.post(world.url("/submissions"), json={"questionId": "q1", "answer": RIGHT,
                                                  "dryRun": True})
    assert world.jobs.specs[-1].payload == {
        "roomId": world.room, "studentId": sid, "questionId": "q1",
        "answer": {"selectedOptions": [], **RIGHT, "query": ""}, "dryRun": True,
        "submittedAt": iso(world.clock.now())}
