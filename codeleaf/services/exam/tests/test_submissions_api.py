"""Submissions: grading through jobs, autosave, dry runs, hidden-case reveals and rate limits."""

from __future__ import annotations

import asyncio
import json

import mongomock
import pytest

from codeleaf.common.ratelimit import RateLimiter
from codeleaf.services.exam.infrastructure.mongo_participants import MongoStandingWriter
from codeleaf.services.exam.infrastructure.mongo_room_data import MongoSubmissionRepository
from codeleaf.services.exam.tests.conftest import CODING, ECHO, MCQ, RIGHT, WRONG, ExamWorld

PY = {"language": "python"}


def _submit(client, world: ExamWorld, question_id: str, answer: dict, **extra):
    return client.post(world.url("/submissions"), json={"questionId": question_id, "answer": answer, **extra})


def test_marks_and_type_come_from_the_stored_question(world: ExamWorld) -> None:
    world.live_exam(ECHO)
    student, sid = world.join()
    response = _submit(student, world, "q1", {**RIGHT, "selectedOptions": [1]}, marks=999, type="mcq")
    assert response.status_code == 200
    body = response.json()
    assert body["score"] == 2 and body["maxScore"] == 2 and body["correct"] is True and body["dryRun"] is False
    history = student.get(world.url(f"/participants/{sid}/submissions")).json()["items"]
    assert history[0]["answer"]["selectedOptions"] == [] and history[0]["graded"]["score"] == 2
    graded_question = world.grader.graded[0][0]
    assert graded_question.marks == 2


def test_unknown_question_and_invalid_answers(world: ExamWorld) -> None:
    world.live_exam(MCQ, CODING)
    student, _ = world.join()
    assert _submit(student, world, "nope", {"selectedOptions": [0]}).json()["error"]["code"] == "QUESTION_NOT_FOUND"
    assert _submit(student, world, "q1", {"selectedOptions": [7]}).status_code == 422
    assert _submit(student, world, "q2", {"code": "pass", "language": "java"}).status_code == 422


def test_autosave_keeps_the_last_graded_score(world: ExamWorld) -> None:
    world.live_exam(ECHO)
    student, sid = world.join()
    _submit(student, world, "q1", RIGHT)
    saved = _submit(student, world, "q1", WRONG, autosave=True).json()
    assert saved == {"questionId": "q1", "autosaved": True, "score": 2, "maxScore": 2}
    record = student.get(world.url(f"/participants/{sid}/submissions")).json()["items"][0]
    assert record["answer"]["code"] == "fail" and record["graded"]["score"] == 2
    assert record["draftSavedAt"]


CHOICES = [{**MCQ, "id": f"m{i}", "mcq": {"options": ["a", "b", "c"], "correctOptions": [i]}} for i in range(3)]


def _choose(client, world: ExamWorld, *options: int) -> None:
    for i, option in enumerate(options):
        saved = _submit(client, world, f"m{i}", {"selectedOptions": [option]}, autosave=True)
        assert saved.status_code == 200 and saved.json()["score"] == 0   # saving never tells whether it is right


def _records(client, world: ExamWorld, sid: str) -> list[dict]:
    return client.get(world.url(f"/participants/{sid}/submissions")).json()["items"]


def _row(world: ExamWorld, sid: str) -> dict:
    rows = world.mentor.get(world.url("/leaderboard")).json()["items"]
    return next(r for r in rows if r["studentId"] == sid)


def test_saved_choices_are_graded_when_the_student_hands_the_exam_in(world: ExamWorld) -> None:
    world.live_exam(*CHOICES, CODING)
    student, sid = world.join()
    _submit(student, world, "q2", {"code": "samples", **PY})
    _choose(student, world, 0, 1, 0)
    assert _row(world, sid)["score"] == 3                       # the choices do not count while the student works
    world.clock.advance(3)
    assert student.post(world.url(f"/participants/{sid}/finish")).status_code == 200
    row = _row(world, sid)
    assert (row["score"], row["answered"], row["correct"]) == (7, 4, 2)
    history = {i["questionId"]: i for i in _records(world.mentor, world, sid)}
    assert history["m2"]["answer"]["selectedOptions"] == [0] and history["m2"]["graded"]["correct"] is False
    assert history["m0"]["submittedAt"] > history["m0"]["draftSavedAt"]


def test_ending_the_exam_grades_the_saved_choices_of_everyone(world: ExamWorld) -> None:
    world.live_exam(*CHOICES, CODING)
    (first, one), (second, two), (_, three) = world.join(), world.join(), world.join()
    _choose(first, world, 0, 1, 2)
    _choose(second, world, 0)
    _submit(second, world, "q2", {"code": "draft only", **PY}, autosave=True)
    assert world.mentor.post(world.url("/end")).status_code == 200
    scores = [(_row(world, s)["score"], _row(world, s)["answered"]) for s in (one, two, three)]
    assert scores == [(6, 3), (2, 1), (0, 0)]
    first_read = _records(world.mentor, world, one)
    world.clock.advance(100)                                     # a later read settles the exam once more, then never
    assert _row(world, one)["score"] == 6 and _records(world.mentor, world, one) == first_read
    graded = len(world.grader.graded)
    world.clock.advance(700)
    assert _row(world, one)["score"] == 6 and len(world.grader.graded) == graded


def test_the_timer_grades_the_saved_choices_too_and_a_failure_is_made_up_for(world: ExamWorld, monkeypatch) -> None:
    world.live_exam(*CHOICES, timed=True, durationMinutes=1)
    student, sid = world.join()
    _choose(student, world, 0, 1, 2)
    with monkeypatch.context() as broken:
        broken.setattr(world.grader, "grade", lambda *_, **__: 1 / 0)
        world.clock.advance(60 + 120 + 1)
        assert _row(world, sid)["score"] == 0
        world.clock.advance(100)
        assert _row(world, sid)["score"] == 0                    # the second time fails too: it is tried again
    world.clock.advance(100)
    assert _row(world, sid)["score"] == 6


def _failing_once(monkeypatch, cls: type, name: str) -> None:
    """The next call fails half way through its work, as when the instance is stopped."""
    real, calls = getattr(cls, name), []

    def flaky(self, *args, **kwargs):
        calls.append(1)
        if len(calls) > 1:
            return real(self, *args, **kwargs)
        if name == "set_standings":
            room, standings = args
            real(self, room, dict(list(standings.items())[:1]))
        raise ConnectionError("stopped")

    monkeypatch.setattr(cls, name, flaky)


@pytest.mark.parametrize(("cls", "name"), [(MongoStandingWriter, "set_standings"),
                                           (MongoSubmissionRepository, "record_choices"),
                                           (MongoSubmissionRepository, "outcomes")])
def test_an_interrupted_end_is_repaired_for_every_student(world: ExamWorld, monkeypatch, cls: type, name: str) -> None:
    world.live_exam(*CHOICES)
    students = [world.join() for _ in range(3)]
    for client, _ in students:
        _choose(client, world, 0, 1, 2)
    _failing_once(monkeypatch, cls, name)
    assert world.mentor.post(world.url("/end")).status_code == 200
    world.clock.advance(100)
    rows = [_row(world, sid) for _, sid in students]
    assert [(r["score"], r["answered"], r["correct"]) for r in rows] == [(6, 3, 3)] * 3
    assert len({r["rank"] for r in rows}) == 1 and len({r["lastSubmissionAt"] for r in rows}) == 1


def test_a_hand_in_that_failed_half_way_is_completed_by_the_retry(world: ExamWorld, monkeypatch) -> None:
    world.live_exam(*CHOICES)
    student, sid = world.join()
    _choose(student, world, 0, 1, 2)
    _failing_once(monkeypatch, MongoStandingWriter, "set_standings")
    with pytest.raises(ConnectionError):
        student.post(world.url(f"/participants/{sid}/finish"))
    assert student.post(world.url(f"/participants/{sid}/finish")).status_code == 200
    assert _row(world, sid)["score"] == 6


def test_handing_in_while_a_submission_is_being_graded_counts_both(world: ExamWorld, monkeypatch) -> None:
    world.live_exam(*CHOICES, CODING)
    student, sid = world.join()
    _choose(student, world, 0, 1, 2)
    real, requests = MongoStandingWriter.set_standings, [world.url(f"/participants/{sid}/finish")]

    def hand_in_first(self, *args) -> None:
        if requests:   # the grading job has read the records and is about to write the score
            assert student.post(requests.pop()).status_code == 200
        real(self, *args)

    monkeypatch.setattr(MongoStandingWriter, "set_standings", hand_in_first)
    assert _submit(student, world, "q2", {"code": "pass", **PY}).json()["score"] == 9
    assert not requests and _row(world, sid)["score"] == 15


def test_everyone_is_graded_with_the_key_as_it_is_at_the_end(world: ExamWorld) -> None:
    world.live_exam(*CHOICES)
    (early, one), (late, two) = world.join(), world.join()
    for client in (early, late):
        _choose(client, world, 2, 1, 2)
    early.post(world.url(f"/participants/{one}/finish"))
    assert _row(world, one)["score"] == 4
    handed_in = {r["questionId"]: r["submittedAt"] for r in _records(world.mentor, world, one)}
    corrected = {**CHOICES[0], "mcq": {"options": ["a", "b", "c"], "correctOptions": [2]}}
    world.clock.advance(5)
    world.paper(corrected, CHOICES[1])                           # one key corrected, one question taken out
    world.mentor.post(world.url("/end"))
    assert [(_row(world, s)["score"], _row(world, s)["answered"]) for s in (one, two)] == [(4, 2), (4, 2)]
    after = {r["questionId"]: r["submittedAt"] for r in _records(world.mentor, world, one)}
    assert after == {**handed_in, "m2": None}


def test_a_choice_saved_at_the_last_moment_counts_even_when_it_is_stored_after_the_end(
        world: ExamWorld, monkeypatch) -> None:
    world.live_exam(*CHOICES)
    student, sid = world.join()
    _choose(student, world, 1)
    real, held = MongoSubmissionRepository.save_draft, []
    with monkeypatch.context() as slow:
        slow.setattr(MongoSubmissionRepository, "save_draft", lambda self, *a, **k: held.append((self, a, k)))
        _choose(student, world, 0)
    student.post(world.url(f"/participants/{sid}/finish"))
    world.mentor.post(world.url("/end"))
    for repository, args, kwargs in held:
        real(repository, *args, **kwargs)
    world.clock.advance(100)
    assert _row(world, sid)["score"] == 2


def test_a_choice_cleared_after_the_hand_in_was_undone_no_longer_counts(world: ExamWorld) -> None:
    world.live_exam({**CHOICES[0], "mcq": {**CHOICES[0]["mcq"], "multiSelect": True}})
    student, sid = world.join()
    _choose(student, world, 0)
    student.post(world.url(f"/participants/{sid}/finish"))
    world.mentor.post(world.url(f"/participants/{sid}/reinstate"))
    world.clock.advance(1)
    _submit(student, world, "m0", {"selectedOptions": []}, autosave=True)
    world.mentor.post(world.url("/end"))
    assert (_row(world, sid)["score"], _row(world, sid)["answered"]) == (0, 0)


def test_results_from_before_the_settlement_existed_stay_as_they_are(world: ExamWorld) -> None:
    world.live_exam(*CHOICES)
    student, sid = world.join()
    _choose(student, world, 0, 1, 2)
    exams = world.harness.mongo.database("codeleaf_exam")["exams"]   # as the previous version ended an exam
    exams.update_one({"_id": world.room}, {"$set": {"status": "ended", "endedAt": world.clock.now(), "locked": True,
                                                    "endReason": "manual"}})
    for seconds in (100, 600, 36_000):
        world.clock.advance(seconds)
        row = _row(world, sid)
        assert (row["score"], row["answered"], row["lastSubmissionAt"]) == (0, 0, None)
    assert student.post(world.url(f"/participants/{sid}/finish")).status_code == 200
    world.clock.advance(5)
    assert _row(world, sid)["score"] == 0 and not world.grader.graded


def test_settling_a_full_room_takes_a_handful_of_database_calls(world: ExamWorld, monkeypatch) -> None:
    world.live_exam(*CHOICES)
    for _ in range(12):
        client, _ = world.join()
        _choose(client, world, 0, 1, 0)
    calls: list[str] = []
    for name in ("find", "find_one", "update_one", "update_many", "bulk_write"):
        real = getattr(mongomock.Collection, name)
        monkeypatch.setattr(mongomock.Collection, name, lambda self, *a, _real=real, _name=name, **k: (
            calls.append(f"{self.name}.{_name}"), _real(self, *a, **k))[1])
    world.mentor.post(world.url("/end"))
    work = [c for c in calls if not c.startswith("exams.")]
    assert sorted(work) == ["participants.bulk_write", *["submissions.find"] * 2, *["submissions.update_many"] * 2]


def test_no_answer_tells_a_student_which_option_is_right_before_the_end(world: ExamWorld) -> None:
    world.live_exam(*CHOICES, CODING)
    student, sid = world.join()
    _submit(student, world, "q2", {"code": "samples", **PY})
    for option in range(3):
        tried = _submit(student, world, "m1", {"selectedOptions": [option]}, dryRun=True)
        assert tried.status_code == 422 and tried.json()["error"]["code"] == "VALIDATION_FAILED"
        sent = _submit(student, world, "m1", {"selectedOptions": [option]}).json()
        assert sent == {"questionId": "m1", "autosaved": True, "score": 0, "maxScore": 2}
    _choose(student, world, 0, 1, 0)

    def hidden() -> bool:
        choices = [r for r in _records(student, world, sid) if r["questionType"] == "mcq"]
        own = student.get(world.url("/leaderboard")).json()["items"][0]
        return (len(choices) == 3 and all(r["graded"] is None and r["submittedAt"] is None for r in choices)
                and (own["score"], own["answered"]) == (3, 1))

    assert hidden() and not any(spec.payload["questionId"] == "m1" for spec in world.jobs.specs)
    student.post(world.url(f"/participants/{sid}/finish"))
    world.clock.advance(5)
    assert _row(world, sid)["score"] == 7 and hidden()           # the mentor sees the marks, the student does not
    world.mentor.post(world.url(f"/participants/{sid}/reinstate"))
    world.clock.advance(5)
    assert hidden()
    world.mentor.post(world.url("/end"))
    world.clock.advance(5)
    assert student.get(world.url("/leaderboard")).json()["items"][0]["score"] == 7
    assert {r["questionId"]: r["graded"]["score"] for r in _records(student, world, sid)}["m1"] == 2


def test_dry_runs_grade_but_are_never_stored(world: ExamWorld) -> None:
    world.live_exam(CODING)
    student, sid = world.join()
    body = _submit(student, world, "q2", {"code": "pass", **PY}, dryRun=True).json()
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
    world.live_exam(ECHO)
    student, sid = world.join()
    world.jobs.hold = True
    queued = _submit(student, world, "q1", RIGHT)
    assert queued.status_code == 202 and queued.json()["job"]["state"] == "queued"
    world.mentor.post(world.url("/end"))
    refused = _submit(student, world, "q1", RIGHT)
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "EXAM_ENDED"
    world.jobs.release()
    world.clock.advance(3)
    rows = world.mentor.get(world.url("/participants")).json()["items"]
    assert rows[0]["studentId"] == sid and rows[0]["score"] == 2


def test_newer_submission_supersedes_and_keys_dedupe(world: ExamWorld) -> None:
    world.live_exam(ECHO)
    student, _ = world.join()
    world.jobs.hold = True
    first = _submit(student, world, "q1", WRONG, submissionKey="k1").json()["job"]["id"]
    same = _submit(student, world, "q1", WRONG, submissionKey="k1").json()["job"]["id"]
    assert first == same
    _submit(student, world, "q1", RIGHT, submissionKey="k2")
    assert world.jobs.jobs[first].view.state.value == "superseded"
    world.jobs.release()
    assert world.mentor.get(world.url("/participants")).json()["items"][0]["score"] == 2


def test_an_old_job_that_runs_again_never_replaces_a_newer_answer(world: ExamWorld) -> None:
    world.live_exam(ECHO)
    student, sid = world.join()
    _submit(student, world, "q1", WRONG)
    first = next(iter(world.jobs.jobs.values()))
    world.clock.advance(60)
    assert _submit(student, world, "q1", RIGHT).json()["score"] == 2
    world.clock.advance(60)
    world.jobs._run(first)   # an operator ran it again

    record = student.get(world.url(f"/participants/{sid}/submissions")).json()["items"][0]
    assert record["answer"]["code"] == "pass" and record["graded"]["score"] == 2
    assert world.mentor.get(world.url("/participants")).json()["items"][0]["score"] == 2

    # A job from before the hand-in time was kept is older than an answer that has one.
    first.spec.payload.pop("submittedAt")
    world.jobs._run(first)
    assert student.get(world.url(f"/participants/{sid}/submissions")).json()["items"][0]["graded"]["score"] == 2


def test_work_saved_while_a_submission_is_graded_is_kept(world: ExamWorld) -> None:
    world.live_exam(ECHO)
    student, sid = world.join()
    _submit(student, world, "q1", WRONG, autosave=True)
    world.clock.advance(1)
    world.jobs.hold = True
    _submit(student, world, "q1", RIGHT)
    world.clock.advance(60)
    _submit(student, world, "q1", {"code": "newer work", **PY}, autosave=True)   # only a draft is newer
    world.clock.advance(60)
    world.jobs.release()
    world.jobs._run(next(iter(world.jobs.jobs.values())))   # at least once: a second run changes nothing
    record = student.get(world.url(f"/participants/{sid}/submissions")).json()["items"][0]
    assert record["graded"]["score"] == 2 and record["answer"]["code"] == "newer work"
    assert _row(world, sid)["score"] == 2


def test_removed_student_job_is_rejected_when_it_runs(world: ExamWorld) -> None:
    world.live_exam(ECHO)
    student, sid = world.join()
    world.jobs.hold = True
    job_id = _submit(student, world, "q1", RIGHT).json()["job"]["id"]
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
    _submit(student, world, "q3", {"selectedOptions": [0]}, autosave=True)
    world.mentor.post(world.url("/end"))
    assert world.mentor.get(world.url("/leaderboard")).json()["items"][0]["score"] == 0.3333


def test_history_is_private_to_the_student_and_the_mentor(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    other, _ = world.join()
    _submit(student, world, "q1", {"selectedOptions": [1]})
    assert other.get(world.url(f"/participants/{sid}/submissions")).status_code in (403, 404)
    assert world.mentor.get(world.url(f"/participants/{sid}/submissions")).json()["total"] == 1


def test_real_submissions_and_dry_runs_have_separate_rate_limits() -> None:
    world = ExamWorld(settings={"rate_limits_enabled": True})
    world.harness.container.resolve(RateLimiter).update(adaptive={"enabled": False})  # the declared limits, whatever the load
    world.live_exam(ECHO)
    student, _ = world.join()
    statuses = [_submit(student, world, "q1", RIGHT).status_code for _ in range(4)]
    assert statuses == [200, 200, 200, 429]
    assert _submit(student, world, "q1", RIGHT, dryRun=True).status_code == 200
    assert _submit(student, world, "q1", RIGHT, autosave=True).status_code == 200
    world.clock.advance(10)
    assert _submit(student, world, "q1", RIGHT).status_code == 200


def test_ndjson_streams_carry_the_same_status_and_body(world: ExamWorld) -> None:
    world.live_exam(ECHO)
    student, _ = world.join()
    headers = {"Accept": "application/x-ndjson"}

    def last_line(**extra) -> dict:
        response = student.post(world.url("/submissions"), headers=headers,
                                json={"questionId": "q1", "answer": RIGHT, **extra})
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


def test_limits_are_checked_off_the_event_loop(world: ExamWorld, monkeypatch) -> None:
    """The check reads several databases; a slow one must not hold up every other request of the instance."""
    world.live_exam(MCQ, CODING)
    student, _ = world.join()
    on_the_loop: list[bool] = []

    def check(self, rule_name: str, subject: str) -> None:
        try:
            asyncio.get_running_loop()
            on_the_loop.append(True)
        except RuntimeError:
            on_the_loop.append(False)

    monkeypatch.setattr(RateLimiter, "check", check)
    assert _submit(student, world, "q1", {"selectedOptions": [1]}).status_code == 200
    student.post(world.url("/runs"), json={"questionId": "q2", "code": "pass", **PY})
    assert on_the_loop == [False, False]
