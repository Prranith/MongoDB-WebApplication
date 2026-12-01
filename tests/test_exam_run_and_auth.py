"""Run (sample cases, temporary), Submit (every case, graded) and exam sign-in."""

import json
import uuid
from unittest.mock import patch

import pytest

from api.index import app
from services.compiler.compiler_service import CompilerService
from services.exam.room_service import RoomService
from services.shared import redis_client
from services.submission.submission_service import SubmissionService

CASES = [
    {"input": "1 2", "expectedOutput": "3", "isSample": True},
    {"input": "2 2", "expectedOutput": "4", "isSample": True},
    {"input": "10 5", "expectedOutput": "15"},
    {"input": "secret", "expectedOutput": "never-shown"},
]
HIDDEN_DATA = ("10 5", "15", "secret", "never-shown")


def _make_room(cases, language="python", start=False):
    mentor = f"mentor-{uuid.uuid4().hex[:6]}"
    room_id = RoomService.create_room("Run", mentor, False, 30, False, False, 5)["roomId"]
    question = {"id": "q1", "type": "coding", "title": "Add", "marks": 10, "allowedLanguages": [language], "testCases": cases}
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "questions", json.dumps([question])]])
    if start:
        RoomService.start_room(room_id, mentor)
    return room_id


@pytest.fixture
def coding_room():
    room_id = _make_room(CASES)
    yield room_id
    redis_client.delete_room(room_id)


@pytest.fixture
def live_room():
    room_id = _make_room(CASES, start=True)
    yield room_id
    redis_client.delete_room(room_id)


def _runs(*outputs):
    return [{"stdout": out, "stderr": err, "code": code} for out, err, code in outputs]


def _leaks_hidden_data(payload) -> bool:
    text = json.dumps(payload)
    return any(item in text for item in HIDDEN_DATA)


# ── Run: sample cases only, temporary ───────────────────────────────────────

def test_run_executes_only_the_sample_cases_and_is_not_a_grade(coding_room):
    fake = _runs(("3\n", "", 0), ("5\n", "", 0))
    with patch.object(CompilerService, "execute_batch", return_value=fake) as run:
        result = SubmissionService.run_sample_cases(coding_room, "q1", "python", "print(sum(map(int,input().split())))")
    assert run.call_args.args[2] == ["1 2", "2 2"]  # hidden inputs are never executed by Run
    assert result["graded"] is False and "verdict" not in result
    assert result["passed"] == 1 and result["total"] == 2
    ok, bad = result["cases"]
    assert ok == {"verdict": "Accepted", "passed": True, "kind": "sample", "label": "Case 1",
                  "input": "1 2", "expected": "3", "stdout": "3\n", "stderr": ""}
    assert bad["verdict"] == "Wrong Answer" and bad["stdout"] == "5\n" and bad["expected"] == "4"
    assert not _leaks_hidden_data(result)


def test_run_with_only_hidden_cases_just_runs_the_program_once():
    room_id = _make_room([{"input": "10 5", "expectedOutput": "15"}])
    try:
        with patch.object(CompilerService, "execute_batch", return_value=_runs(("hello world", "", 0))) as run:
            result = SubmissionService.run_sample_cases(room_id, "q1", "python", "print('hello world')")
        assert run.call_args.args[2] == [""]
        assert result["cases"] == [] and result["plain"]["stdout"] == "hello world" and result["graded"] is False
    finally:
        redis_client.delete_room(room_id)


def test_run_route_samples_mode(coding_room):
    app.testing = True
    fake = _runs(("3", "", 0), ("4", "", 0))
    with patch.object(CompilerService, "execute_batch", return_value=fake), \
         patch.object(RoomService, "get_room_status", return_value={"roomStatus": "live"}), \
         patch("api.routes.exam_routes._assert_student_account"):
        res = app.test_client().post(f"/api/exam/room/{coding_room}/run", json={
            "studentId": "s1", "questionId": "q1", "language": "python", "code": "x", "mode": "samples",
        })
    data = res.get_json()
    assert res.status_code == 200 and data["passed"] == 2 and data["total"] == 2 and data["graded"] is False
    assert not _leaks_hidden_data(data)


# ── Submit: every case graded, hidden ones as verdicts only ─────────────────

def test_submit_grades_every_case_and_returns_hidden_cases_as_verdicts_only(live_room):
    fake = _runs(("3\n", "", 0), ("5\n", "", 0), ("15\n", "", 0), ("", "Traceback: boom", 1))
    with patch.object(CompilerService, "execute_batch", return_value=fake) as run:
        res = SubmissionService.submit_answer(live_room, "s1", "q1", "coding", 10, {"code": "x", "language": "python"})
    assert run.call_args.args[2] == ["1 2", "2 2", "10 5", "secret"]  # samples and hidden cases
    assert res["passedCount"] == 2 and res["totalCount"] == 4 and res["score"] == 5.0 and res["correct"] is False
    assert res["verdict"] == "Wrong Answer"  # the first failing case decides
    sample_ok, sample_bad, hidden_ok, hidden_bad = res["cases"]
    assert sample_ok["kind"] == "sample" and sample_ok["input"] == "1 2" and sample_ok["stdout"] == "3\n"
    assert sample_bad["verdict"] == "Wrong Answer"
    assert hidden_ok == {"verdict": "Accepted", "passed": True, "kind": "hidden", "label": "Hidden case 1"}
    assert hidden_bad == {"verdict": "Runtime Error", "passed": False, "kind": "hidden", "label": "Hidden case 2"}
    assert not _leaks_hidden_data(res)


def test_submit_route_returns_the_verdict_and_cases(live_room):
    app.testing = True
    fake = _runs(("3", "", 0), ("4", "", 0), ("15", "", 0), ("never-shown", "", 0))
    with patch.object(CompilerService, "execute_batch", return_value=fake), \
         patch("api.routes.exam_routes._assert_student_account"):
        res = app.test_client().post(f"/api/exam/room/{live_room}/submit", json={
            "studentId": "s1", "questionId": "q1", "type": "coding", "marks": 10, "language": "python", "code": "x",
        })
    data = res.get_json()
    assert res.status_code == 200 and data["verdict"] == "Accepted" and data["score"] == 10 and len(data["cases"]) == 4
    assert [case["kind"] for case in data["cases"]] == ["sample", "sample", "hidden", "hidden"]
    assert not _leaks_hidden_data(data)


# ── Verdict rules ───────────────────────────────────────────────────────────

def test_compile_error_is_only_reported_for_compiled_languages():
    error = "Main.java:3: error: ';' expected"
    cases = [{"input": "1", "expectedOutput": "1", "isSample": True}, {"input": "2", "expectedOutput": "2"}]
    runs = _runs(("", error, 1), ("", error, 1))
    java = SubmissionService._case_entries("java", cases, runs)
    assert java["verdict"] == "Compilation Error" and {c["verdict"] for c in java["cases"]} == {"Compilation Error"}
    assert java["error"] == error  # shown once, even though the failing cases are hidden
    python = SubmissionService._case_entries("python", cases, _runs(("", "NameError: name 'x' is not defined", 1)) * 2)
    assert python["verdict"] == "Runtime Error"


def test_case_comparison_ignores_blank_lines_and_trailing_spaces_but_needs_clean_exit():
    assert SubmissionService._case_matches({"stdout": "1 \n\n2\n", "code": 0}, "1\n2")
    assert not SubmissionService._case_matches({"stdout": "1\n2", "code": 1}, "1\n2")
    assert SubmissionService._case_verdict({"stdout": "", "stderr": "Time limit exceeded", "code": 124}, "x") == "Time Limit Exceeded"


# ── Sign-in ─────────────────────────────────────────────────────────────────

def test_exam_and_meeting_apis_require_sign_in(monkeypatch):
    monkeypatch.setenv("EXAM_AUTH_REQUIRED", "1")
    app.testing = True
    client = app.test_client()
    for path in ("/api/exam/room/12345678901/status", "/api/meeting/room-status?roomId=12345678901"):
        res = client.get(path)
        assert res.status_code == 401 and res.get_json()["code"] == "AUTH_REQUIRED", path
    with patch("services.auth.auth_service.current_user", return_value={"id": "u1", "email": "a@b.c", "name": "A"}):
        assert client.get("/api/exam/room/12345678901/status").status_code == 404  # signed in: reaches the API
