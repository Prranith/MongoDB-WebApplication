"""Submissions: grading through jobs, autosave, dry runs, hidden-case reveals and rate limits."""

from __future__ import annotations

import json

from codeleaf.services.exam.tests.conftest import CODING, MCQ, ExamWorld

PY = {"language": "python"}


def _submit(client, world: ExamWorld, question_id: str, answer: dict, **extra):
    return client.post(world.url("/submissions"), json={"questionId": question_id, "answer": answer, **extra})


def test_marks_and_type_come_from_the_stored_question(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    response = _submit(student, world, "q1", {"selectedOptions": [1], "code": "ignored"}, marks=999, type="coding")
    assert response.status_code == 200
    body = response.json()
    assert body["score"] == 2 and body["maxScore"] == 2 and body["correct"] is True and body["dryRun"] is False
    history = student.get(world.url(f"/participants/{sid}/submissions")).json()["items"]
    assert history[0]["answer"]["code"] == "" and history[0]["graded"]["score"] == 2
    graded_question = world.grader.graded[0][0]
    assert graded_question.marks == 2


def test_unknown_question_and_invalid_answers(world: ExamWorld) -> None:
    world.live_exam(MCQ, CODING)
    student, _ = world.join()
    assert _submit(student, world, "nope", {"selectedOptions": [0]}).json()["error"]["code"] == "QUESTION_NOT_FOUND"
    assert _submit(student, world, "q1", {"selectedOptions": [7]}).status_code == 422
    assert _submit(student, world, "q2", {"code": "pass", "language": "java"}).status_code == 422


def test_autosave_keeps_the_last_graded_score(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    _submit(student, world, "q1", {"selectedOptions": [1]})
    saved = _submit(student, world, "q1", {"selectedOptions": [0]}, autosave=True).json()
    assert saved == {"questionId": "q1", "autosaved": True, "score": 2, "maxScore": 2}
    record = student.get(world.url(f"/participants/{sid}/submissions")).json()["items"][0]
    assert record["answer"]["selectedOptions"] == [0] and record["graded"]["score"] == 2
    assert record["draftSavedAt"]


def test_dry_runs_grade_but_are_never_stored(world: ExamWorld) -> None:
    world.live_exam(MCQ, CODING)
    student, sid = world.join()
    for question, answer in (("q1", {"selectedOptions": [1]}), ("q2", {"code": "pass", **PY})):
        body = _submit(student, world, question, answer, dryRun=True).json()
        assert body["dryRun"] is True and body["correct"] is True
    assert student.get(world.url(f"/participants/{sid}/submissions")).json()["items"] == []
    assert world.mentor.get(world.url("/participants")).json()["items"][0]["score"] == 0
    assert world.jobs.specs[0].supersede_scope is None


def test_coding_results_never_leak_hidden_case_data(world: ExamWorld) -> None:
    world.live_exam(CODING)
    student, _ = world.join()
    body = _submit(student, world, "q2", {"code": "samples", **PY}).json()
    assert body["passed"] == 1 and body["total"] == 3 and body["score"] == 3
    assert "SECRET" not in json.dumps(body) and "hidden-expected" not in json.dumps(body)
    assert body["revealed"] is None and body["revealsLeft"] is None


def test_hidden_failures_reveal_three_times_without_the_input_and_refund_when_nothing_shown(
        world: ExamWorld) -> None:
    world.live_exam(CODING, revealHiddenFailures=True)
    student, sid = world.join()
    passed = _submit(student, world, "q2", {"code": "pass", **PY}).json()
    assert passed["revealed"] is None and passed["revealsLeft"] == 3              # refunded
    lefts = []
    for _ in range(4):
        body = _submit(student, world, "q2", {"code": "samples", **PY}).json()
        lefts.append((body["revealed"] is not None, body["revealsLeft"]))
        if body["revealed"]:
            assert body["revealed"] == {"index": 1, "expectedOutput": "hidden-expected-a", "actualOutput": "wrong-1"}
    assert lefts == [(True, 2), (True, 1), (True, 0), (False, 0)]
    dry = _submit(student, world, "q2", {"code": "samples", **PY}, dryRun=True).json()
    assert dry["revealed"] is None
    stored = json.dumps(list(world.harness.mongo.database("codeleaf_exam")["submissions"].find({}, {"_id": 0}),),
                        default=str)
    assert "hidden-expected" not in stored and "SECRET" not in stored
    history = student.get(world.url(f"/participants/{sid}/submissions")).json()
    assert "hidden-expected" not in json.dumps(history)


def test_queued_job_returns_202_and_is_graded_even_after_the_exam_ends(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    world.jobs.hold = True
    queued = _submit(student, world, "q1", {"selectedOptions": [1]})
    assert queued.status_code == 202 and queued.json()["job"]["state"] == "queued"
    world.mentor.post(world.url("/end"))
    refused = _submit(student, world, "q1", {"selectedOptions": [1]})
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "EXAM_ENDED"
    world.jobs.release()
    world.clock.advance(3)
    rows = world.mentor.get(world.url("/participants")).json()["items"]
    assert rows[0]["studentId"] == sid and rows[0]["score"] == 2


def test_newer_submission_supersedes_and_keys_dedupe(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, _ = world.join()
    world.jobs.hold = True
    first = _submit(student, world, "q1", {"selectedOptions": [0]}, submissionKey="k1").json()["job"]["id"]
    same = _submit(student, world, "q1", {"selectedOptions": [0]}, submissionKey="k1").json()["job"]["id"]
    assert first == same
    _submit(student, world, "q1", {"selectedOptions": [1]}, submissionKey="k2")
    assert world.jobs.jobs[first].view.state.value == "superseded"
    world.jobs.release()
    assert world.mentor.get(world.url("/participants")).json()["items"][0]["score"] == 2


def test_removed_student_job_is_rejected_when_it_runs(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    world.jobs.hold = True
    job_id = _submit(student, world, "q1", {"selectedOptions": [1]}).json()["job"]["id"]
    world.mentor.delete(world.url(f"/participants/{sid}"))
    world.jobs.release()
    view = world.jobs.jobs[job_id].view
    assert view.state.value == "failed" and view.error.code == "PARTICIPANT_REMOVED"


def test_only_active_participants_of_a_live_exam_submit(world: ExamWorld) -> None:
    world.create()
    world.paper(MCQ)
    student, _ = world.join()
    early = _submit(student, world, "q1", {"selectedOptions": [1]})
    assert early.status_code == 409 and early.json()["error"]["code"] == "EXAM_NOT_LIVE"
    world.start()
    outsider = _submit(world.client("outsider"), world, "q1", {"selectedOptions": [1]})
    assert outsider.status_code == 403 and outsider.json()["error"]["code"] == "NOT_A_PARTICIPANT"
    assert _submit(world.mentor, world, "q1", {"selectedOptions": [1]}).status_code == 403


def test_partial_credit_scores_are_fractional(world: ExamWorld) -> None:
    question = {"id": "q3", "type": "mcq", "text": "Pick two", "marks": 1,
                "mcq": {"options": ["a", "b", "c", "d"], "correctOptions": [0, 1, 2], "multiSelect": True,
                        "partialCredit": True}}
    world.live_exam(question)
    student, _ = world.join()
    assert _submit(student, world, "q3", {"selectedOptions": [0]}).json()["score"] == 0.3333


def test_history_is_private_to_the_student_and_the_mentor(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    other, _ = world.join()
    _submit(student, world, "q1", {"selectedOptions": [1]})
    assert other.get(world.url(f"/participants/{sid}/submissions")).status_code in (403, 404)
    assert world.mentor.get(world.url(f"/participants/{sid}/submissions")).json()["total"] == 1


def test_real_submissions_and_dry_runs_have_separate_rate_limits() -> None:
    world = ExamWorld(settings={"rate_limits_enabled": True})
    world.live_exam(MCQ)
    student, _ = world.join()
    statuses = [_submit(student, world, "q1", {"selectedOptions": [1]}).status_code for _ in range(4)]
    assert statuses == [200, 200, 200, 429]
    assert _submit(student, world, "q1", {"selectedOptions": [1]}, dryRun=True).status_code == 200
    assert _submit(student, world, "q1", {"selectedOptions": [1]}, autosave=True).status_code == 200
    world.clock.advance(10)
    assert _submit(student, world, "q1", {"selectedOptions": [1]}).status_code == 200


def test_ndjson_streams_carry_the_same_status_and_body(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, _ = world.join()
    headers = {"Accept": "application/x-ndjson"}

    def last_line(**extra) -> dict:
        response = student.post(world.url("/submissions"), headers=headers,
                                json={"questionId": "q1", "answer": {"selectedOptions": [1]}, **extra})
        assert response.status_code == 200
        return json.loads(response.text.strip().splitlines()[-1])

    done = last_line()
    assert done["type"] == "result" and done["status"] == 200 and done["body"]["score"] == 2
    world.jobs.hold = True
    queued = last_line()
    assert queued["status"] == 202 and queued["body"]["job"]["state"] == "queued"
    world.jobs.hold = False
    world.mentor.post(world.url("/end"))
    refused = last_line()
    assert refused["status"] == 409 and refused["body"]["error"]["code"] == "EXAM_ENDED"


def test_a_removed_student_is_told_before_being_throttled() -> None:
    world = ExamWorld(settings={"rate_limits_enabled": True})
    world.live_exam(MCQ, CODING)
    student, sid = world.join()
    for _ in range(3):
        _submit(student, world, "q1", {"selectedOptions": [1]})
    world.mentor.delete(world.url(f"/participants/{sid}"))
    for _ in range(3):
        response = _submit(student, world, "q1", {"selectedOptions": [1]})
        assert response.status_code == 403 and response.json()["error"]["code"] == "PARTICIPANT_REMOVED"
        run = student.post(world.url("/runs"), json={"questionId": "q2", "language": "python", "code": "print(1)",
                                                     "mode": "samples"})
        assert run.status_code == 403 and run.json()["error"]["code"] == "PARTICIPANT_REMOVED"
