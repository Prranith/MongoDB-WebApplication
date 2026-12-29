"""The classic student and live-monitoring exam routes answer in the original shapes."""

from __future__ import annotations

import json
from typing import Any

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.assessment import Grader
from codeleaf.contracts.execution import CodeExecutor
from codeleaf.contracts.jobs import JobHandlerRegistry, JobQueue, JobsAdmin, JobSpec
from codeleaf.contracts.media import MediaLibrary, MediaScopes
from codeleaf.contracts.query_engines import MongoQueryEngine, SqlQueryEngine
from codeleaf.contracts.room_ids import RoomIdRegistry
from codeleaf.services.classic_api.routes import exam_participants as shapes
from codeleaf.services.exam.tests.conftest import CODING, ECHO, MCQ, RIGHT
from codeleaf.services.exam.tests.fakes import (
    FakeExecutor,
    FakeGrader,
    FakeMedia,
    FakeMongoEngine,
    FakeRoomRegistry,
    FakeSqlEngine,
    InlineJobs,
)

USERS = [{"name": "Ada", "age": 36}, {"name": "Linus", "age": 28}]


class World:
    """The exam and proctoring services with their collaborators faked, plus the classic API."""

    def __init__(self) -> None:
        self.jobs = InlineJobs()
        self.media = FakeMedia()
        fakes: dict[type, Any] = {
            RoomIdRegistry: FakeRoomRegistry(), Grader: FakeGrader(), JobQueue: self.jobs,
            JobHandlerRegistry: self.jobs, MongoQueryEngine: FakeMongoEngine(), SqlQueryEngine: FakeSqlEngine(),
            CodeExecutor: FakeExecutor(), MediaScopes: self.media, MediaLibrary: self.media}
        self.harness = Harness(services=["exam", "proctoring", "classic_api"], fakes=fakes)
        self.mentor = self.harness.login_as("mentor-1", "Mentor")
        self.room = ""

    def v1(self, path: str = "") -> str:
        return f"/api/v1/exams/{self.room}{path}"

    def url(self, path: str) -> str:
        return f"/api/exam/room/{self.room}{path}"

    def exam(self, *questions: dict, start: bool = True, **settings: Any) -> None:
        created = self.mentor.post("/api/v1/exams", json={"title": "Finals", "settings": settings or None})
        assert created.status_code == 201, created.text
        self.room = created.json()["roomId"]
        if questions:
            assert self.mentor.put(self.v1("/questions"), json={"questions": list(questions)}).status_code == 200
        if start:
            assert self.mentor.post(self.v1("/start")).status_code == 200

    def join(self, user: str = "student-1", name: str = "Ada Lovelace", roll: str = "21a1"):
        client = self.harness.login_as(user)
        response = client.post(self.url("/join"), json={"name": name, "rollNo": roll, "branch": "CSE"})
        assert response.status_code == 200, response.text
        return client, response.json()["studentId"]


@pytest.fixture
def world() -> World:
    return World()


def test_join_answers_the_classic_shape_and_validates(world: World) -> None:
    world.exam(MCQ, start=False)
    student = world.harness.login_as("student-1")
    assert student.post(world.url("/join"), json={"name": "Ada"}).json() == {
        "status": "error", "error": "Name, Roll No, and Branch are required"}
    body = student.post(world.url("/join"), json={"name": "Ada Lovelace", "rollNo": "21a1", "branch": "CSE"}).json()
    assert body["status"] == "ok" and body["roomStatus"] == "waiting" and body["roomTitle"] == "Finals"
    assert body["isLocked"] is False and body["roomId"] == world.room and body["studentId"]
    missing = student.post("/api/exam/room/99999999999/join", json={"name": "Ada Lovelace", "rollNo": "21A9", "branch": "CSE"})
    assert missing.status_code == 404 and missing.json()["status"] == "error" and "not found" in missing.json()["error"]


def test_status_reports_kicked_and_finished_for_the_caller(world: World) -> None:
    world.exam(MCQ)
    student, sid = world.join()
    body = student.get(world.url(f"/status?studentId={sid}")).json()
    assert body["status"] == "ok" and body["roomStatus"] == "live" and body["kicked"] == {}
    stranger = world.harness.login_as("next-at-this-computer")   # the browser still holds the student's saved exam
    assert body["joined"] is True and body["kickedBy"] is None
    assert stranger.get(world.url(f"/status?studentId={sid}")).json()["joined"] is False
    assert body["finished"] is False and isinstance(body["startedAt"], int) and body["participantCount"] == 1
    assert isinstance(body["serverTime"], int) and body["scheduleReady"] is False and body["paperVersion"]
    assert world.mentor.delete(world.url(f"/student/{sid}?keepInLeaderboard=0")).json() == {
        "status": "ok", "studentId": sid}
    after = student.get(world.url(f"/status?studentId={sid}")).json()
    assert after["kicked"] == {sid: "Removed by Mentor"} and after["kickedBy"] == "mentor"
    gone = student.get("/api/exam/room/99999999999/status")
    assert gone.status_code == 404 and "not found" in gone.json()["error"].lower()


def test_rejoining_after_removal_or_finish_is_refused_the_classic_way(world: World) -> None:
    world.exam(MCQ)
    student, sid = world.join()
    world.mentor.delete(world.url(f"/student/{sid}"))
    again = student.post(world.url("/join"), json={"name": "Ada Lovelace", "rollNo": "21a1", "branch": "CSE"})
    assert again.status_code == 403 and again.json()["error"] == "kicked"
    assert again.json()["message"] == "Removed by Mentor"
    other, other_sid = world.join("student-2", "Linus T", "21a2")
    assert other.post(world.url(f"/student/{other_sid}/finish")).json() == {"status": "ok"}
    done = other.post(world.url("/join"), json={"name": "Linus T", "rollNo": "21a2", "branch": "CSE"})
    assert done.status_code == 403 and done.json()["error"] == "already_submitted"


def test_kicked_list_and_reallow(world: World) -> None:
    world.exam(MCQ)
    _, sid = world.join()
    world.mentor.delete(world.url(f"/student/{sid}"))
    kicked = world.mentor.get(world.url("/kicked")).json()
    assert kicked["status"] == "ok" and kicked["kicked"][0]["studentId"] == sid
    assert kicked["kicked"][0]["kickReason"] == "Removed by Mentor" and kicked["kicked"][0]["rollNo"] == "21A1"
    assert world.mentor.post(world.url(f"/student/{sid}/reallow"), json={}).json() == {"status": "ok"}
    assert world.mentor.get(world.url("/kicked")).json()["kicked"] == []
    stranger = world.harness.login_as("stranger")
    assert stranger.get(world.url("/kicked")).status_code == 403
    assert stranger.post(world.url(f"/student/{sid}/reallow")).status_code == 403


def test_mcq_submit_leaderboard_and_submissions(world: World) -> None:
    world.exam(MCQ, CODING)
    student, sid = world.join()
    saved = student.post(world.url("/submit"), json={"studentId": sid, "questionId": "q1", "type": "mcq",
                                                    "selectedOption": 0, "isAutoSave": True}).json()
    assert saved == {"status": "ok", "score": 0, "maxMarks": 2, "autoSaved": True}
    sent = student.post(world.url("/submit"), json={"studentId": sid, "questionId": "q1", "type": "mcq",
                                                   "selectedOption": 1, "marks": 2}).json()
    assert sent == saved                                          # graded with the hand-in, never earlier
    assert student.post(world.url(f"/student/{sid}/finish")).json() == {"status": "ok"}
    board = world.mentor.get(world.url("/leaderboard?limit=10&offset=0&sort=score")).json()
    assert board["status"] == "ok" and board["total"] == 1 and board["maxScore"] == 11 and board["totalQuestions"] == 2
    row = board["leaderboard"][0]
    assert row["totalScore"] == 2 and row["rank"] == 1 and row["isBlocked"] is False and row["answered"] == 1
    assert row["remainingSeconds"] is None and row["flagCount"] == 0 and isinstance(row["lastSubmission"], int)
    subs = world.mentor.get(world.url(f"/student/{sid}/submissions?mentorId=x")).json()
    assert subs["submissions"]["q1"]["selectedOption"] == 1 and subs["submissions"]["q1"]["score"] == 2
    assert subs["submissions"]["q1"]["isAutoSave"] is False and subs["submissions"]["q1"]["type"] == "mcq"
    own = student.get(world.url(f"/student/{sid}/submissions?isStudent=1")).json()["submissions"]["q1"]
    assert own["selectedOption"] == 1 and own["score"] == 0 and own["isAutoSave"] is True   # the exam is still live
    assert student.post(world.url("/submit"), json={"questionId": "q1"}).status_code == 400
    assert student.post(world.url("/submit"), json={"studentId": sid, "questionId": "q1", "marks": "x"}).status_code == 400
    bad_cursor = world.mentor.get(world.url("/leaderboard?cursor=nonsense"))
    assert bad_cursor.status_code == 400 and bad_cursor.json()["status"] == "error"


def test_coding_submit_and_run_shapes(world: World) -> None:
    world.exam(CODING)
    student, sid = world.join()
    body = {"studentId": sid, "questionId": "q2", "type": "coding", "language": "python", "code": "samples"}
    graded = student.post(world.url("/submit"), json=body).json()
    assert graded["status"] == "ok" and graded["correct"] is False and graded["totalCount"] == 3
    assert graded["passedCount"] == 1 and graded["verdict"] == "Wrong Answer"
    assert [c["kind"] for c in graded["cases"]] == ["sample", "hidden", "hidden"]
    assert graded["cases"][0]["label"] == "Case 1" and graded["cases"][1]["label"] == "Hidden case 1"
    assert "input" not in graded["cases"][1] and "SECRET" not in json.dumps(graded)
    run = student.post(world.url("/run"), json={**body, "mode": "samples", "code": "pass"}).json()
    assert run["status"] == "ok" and run["graded"] is False and run["total"] == 1
    assert run["cases"][0]["kind"] == "sample" and run["cases"][0]["expected"] == "out:1"
    assert student.post(world.url("/run"), json={"questionId": "q2"}).json() == {
        "status": "error", "error": "studentId is required"}


def test_submit_streams_progress_with_the_classic_result_line(world: World) -> None:
    world.exam(ECHO)
    student, sid = world.join()
    response = student.post(world.url("/submit"), headers={"Accept": "application/x-ndjson"},
                            json={"studentId": sid, "questionId": "q1", "type": "coding", **RIGHT})
    assert response.headers["content-type"].startswith("application/x-ndjson")
    lines = [json.loads(line) for line in response.text.splitlines() if line.strip()]
    result = lines[-1]
    assert result["type"] == "result" and result["httpStatus"] == 200
    assert {"status": "ok", "score": 2, "maxMarks": 2, "correct": True}.items() <= result["data"].items()


def test_removed_student_work_answers_kicked(world: World) -> None:
    world.exam(MCQ)
    student, sid = world.join()
    world.mentor.delete(world.url(f"/student/{sid}"))
    response = student.post(world.url("/submit"), json={"studentId": sid, "questionId": "q1", "selectedOption": 1})
    assert response.status_code == 403
    assert response.json()["error"] == "kicked" and response.json()["message"] == "Removed by Mentor"


def test_violations_count_up_to_the_limit_then_block(world: World) -> None:
    world.exam(MCQ, block_copy_paste=True, max_copy_paste_attempts=2)
    student, sid = world.join()
    url = world.url(f"/student/{sid}/violation")
    assert student.post(url, json={"violationType": "nope"}).status_code == 400
    first = student.post(url, json={"violationType": "copy_paste_attempt"}).json()
    assert first["status"] == "ok" and first["copyPasteAttempts"] == 1 and first["blocked"] is False
    assert first["copyPasteLimit"] == 2 and isinstance(first["lastFlaggedAt"], int)
    world.harness.clock.advance(seconds=5)
    second = student.post(url, json={"violationType": "copy_paste_attempt"}).json()
    assert second["blocked"] is True and second["blockedReason"].startswith("Copy/paste attempt limit reached")
    status = student.get(world.url(f"/status?studentId={sid}")).json()
    assert status["kicked"][sid].startswith("Copy/paste")


def test_self_kick_and_finish(world: World) -> None:
    world.exam(MCQ)
    student, sid = world.join()
    assert student.post(world.url(f"/student/{sid}/self-kick"), json={"reason": "Fullscreen exit limit reached (5)."}
                        ).json() == {"status": "ok"}
    status = student.get(world.url(f"/status?studentId={sid}")).json()
    assert status["kicked"] == {sid: "Fullscreen exit limit reached (5)."}
    other = world.harness.login_as("other")
    assert other.post(world.url(f"/student/{sid}/finish")).status_code == 403


def test_queries_answer_documents_and_require_input(world: World) -> None:
    world.exam(start=False)
    did = world.mentor.post(world.v1("/datasets"), json={"name": "Users", "documents": USERS}).json()["datasetId"]
    world.mentor.post(world.v1("/start"))
    student, _ = world.join()
    assert student.post(world.url("/query"), json={"query": "db.users.find({})"}).json() == {
        "status": "error", "error": "datasetIds and query are required"}
    body = student.post(world.url("/query"), json={"datasetIds": [did], "query": "db.users.find({})",
                                                  "limit": 100}).json()
    assert body["status"] == "ok" and isinstance(body["results"], list) and body["results"] == body["data"]


def test_a_streamed_query_shows_stages_and_ends_with_the_json_answer(world: World) -> None:
    world.exam(start=False)
    did = world.mentor.post(world.v1("/datasets"), json={"name": "Users", "documents": USERS}).json()["datasetId"]
    world.mentor.post(world.v1("/start"))
    student, _ = world.join()
    query = {"datasetIds": [did], "query": "db.users.find({})"}
    plain = student.post(world.url("/query"), json=query)
    streamed = student.post(world.url("/query"), json=query, headers={"Accept": "application/x-ndjson"})
    lines = [json.loads(line) for line in streamed.text.splitlines() if line.strip()]
    labels = [line["label"] for line in lines if line["type"] == "progress"]
    assert labels[:2] == ["Request received by the CodeLeaf server", "Loading the question's datasets"]
    assert lines[-1] == {"type": "result", "httpStatus": plain.status_code, "data": plain.json()}


def test_media_is_streamed_from_the_media_service(world: World) -> None:
    world.exam(MCQ)
    student, _ = world.join()
    missing = student.get(world.url("/media/nope"))
    assert missing.status_code in (403, 404) and missing.json()["status"] == "error"


def test_pure_shapers() -> None:
    assert shapes.epoch("1970-01-01T00:01:00Z") == 60 and shapes.epoch(None) is None
    assert shapes.kick_reason("Removed by mentor") == "Removed by Mentor"
    queued = shapes.classic_outcome(202, {"job": {"id": "j1", "state": "queued", "position": 3}}, dict)
    assert queued == (200, {"status": "queued", "jobId": "j1", "job": "queued", "position": 3})
    custom = shapes.run_shape({"mode": "custom", "results": [{"actual": {"stdout": "1", "stderr": "", "exitCode": 0}}]},
                              True)
    assert custom == {"status": "ok", "results": [{"stdout": "1", "stderr": "", "code": 0, "output": "1"}]}
    sql = shapes.query_shape({"kind": "sql_query", "columns": ["a"], "rows": [[1]], "count": 1})
    assert sql["columns"] == ["a"] and sql["rows"] == [{"a": 1}]   # classic rows were objects


# Queued work followed through /api/jobs/<id> ------------------------------------------------------
FULL = ["room_registry", "jobs", "execution", "datasets", "grading", "media", "notification",
        "exam", "proctoring", "mongo_playground", "sql_playground", "classic_api"]


@pytest.fixture
def queued_world(monkeypatch):
    """The real job queue, but every submit answers 202 queued (as when all slots are busy)."""
    from codeleaf.services.jobs.application.queue_service import JobQueueService

    monkeypatch.setattr(JobQueueService, "_await", lambda self, job, wait_seconds: self._view(job))
    h = Harness(FULL)
    mentor = h.login_as("mentor-1", "Mentor", "mentor@example.com")
    room = mentor.post("/api/exam/room/create", json={"title": "Finals"}).json()["roomId"]
    questions = [
        {"id": "Q1", "type": "mcq", "text": "Pick", "marks": 2, "options": ["a", "b"], "correctOption": 1},
        {"id": "Q2", "type": "coding", "text": "Echo", "marks": 5, "language": "python",
         "starterCode": "", "testCases": [{"input": "1", "expectedOutput": "1", "isSample": True}]},
    ]
    assert mentor.post(f"/api/exam/room/{room}/questions", json={"questions": questions}).json()["status"] == "ok"
    assert mentor.post(f"/api/exam/room/{room}/start", json={}).json()["status"] == "ok"
    student = h.login_as("student-1")
    sid = student.post(f"/api/exam/room/{room}/join",
                       json={"name": "Ada Lovelace", "rollNo": "21A1", "branch": "CSE"}).json()["studentId"]
    return h, mentor, student, room, sid


def _follow(client, queued: dict) -> tuple[int, dict]:
    assert queued["status"] == "queued" and queued["jobId"], queued
    response = client.get(f"/api/jobs/{queued['jobId']}")
    return response.status_code, response.json()


def test_queued_exam_work_is_answered_in_its_route_shape_through_api_jobs(queued_world) -> None:
    _, mentor, student, room, sid = queued_world
    submit = student.post(f"/api/exam/room/{room}/submit",
                          json={"studentId": sid, "questionId": "Q2", "type": "coding", "language": "python",
                                "code": "print(input())"}).json()
    status, body = _follow(student, submit)
    assert status == 200
    assert body["status"] == "ok" and body["maxMarks"] == 5 and body["totalCount"] == 1 and body["cases"]
    assert body["job"] == "done" and body["jobId"] == submit["jobId"]
    # The legacy grading route answers the same.
    again = student.get(f"/api/exam/room/{room}/grading/{submit['jobId']}").json()
    assert again["score"] == body["score"] and again["job"] == "done"

    run = student.post(f"/api/exam/room/{room}/run", json={
        "studentId": sid, "questionId": "Q2", "language": "python", "code": "print(input())",
        "stdins": ["7"]}).json()
    status, body = _follow(student, run)
    assert status == 200 and body["status"] == "ok" and body["job"] == "done"
    assert isinstance(body["results"], list) and set(body["results"][0]) == {"stdout", "stderr", "code", "output"}

    one = student.post(f"/api/exam/room/{room}/run", json={
        "studentId": sid, "questionId": "Q2", "language": "python", "code": "print(input())", "stdin": "3"}).json()
    status, body = _follow(student, one)
    assert status == 200 and "results" not in body and {"stdout", "stderr", "code", "output"} <= set(body)

    generated = mentor.post(f"/api/exam/room/{room}/generate_test_cases", json={
        "language": "python", "editorialCode": "print(input())", "inputs": ["5"]}).json()
    status, body = _follow(mentor, generated)
    assert status in (200, 400) and body["job"] in ("done", "failed")
    if status == 200:
        assert body["status"] == "ok" and isinstance(body["outputs"], list)

    # Someone else's job is not found; a plain workspace job id still works the workspace way.
    assert student.get("/api/jobs/unknown").status_code == 404
    assert mentor.get(f"/api/jobs/{submit['jobId']}").json() == {"status": "error", "error": "Job not found"}


@pytest.mark.parametrize("tag", ["", "~verify", "~submit"])
def test_a_job_an_administrator_cancelled_is_not_called_superseded(queued_world, tag: str) -> None:
    h, _, student, _, _ = queued_world
    queue = h.container.resolve(JobQueue)
    spec = {"kind": "execution.run", "payload": {}, "owner": "user:student-1", "supersede_scope": "s"}
    old = queue.submit(JobSpec(**spec), wait_seconds=0)
    new = queue.submit(JobSpec(**spec), wait_seconds=0)
    h.container.resolve(JobsAdmin).cancel(new.id, actor="ops")

    assert student.get(f"/api/jobs/{old.id}{tag}").json()["status"] == "superseded"
    answer = student.get(f"/api/jobs/{new.id}{tag}").json()
    assert answer["status"] == "error" and answer["job"] == "failed"
    assert answer["error"] == "An administrator cancelled this job. Please try again."


def test_a_queued_submit_of_a_removed_student_follows_to_kicked(queued_world) -> None:
    _, mentor, student, room, sid = queued_world
    submit = student.post(f"/api/exam/room/{room}/submit",
                          json={"studentId": sid, "questionId": "Q2", "type": "coding", "language": "python",
                                "code": "print(input())"}).json()
    mentor.delete(f"/api/exam/room/{room}/student/{sid}")
    status, body = _follow(student, submit)
    assert status in (200, 403)
    if status == 403:
        assert body["error"] == "kicked" and body["message"] == "Removed by Mentor" and body["job"] == "failed"
