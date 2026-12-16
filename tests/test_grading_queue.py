"""Grading queue: coding submissions are stored as jobs and graded by open requests."""

import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest

from api.index import app
from services.compiler.compiler_service import CompilerService
from services.execution import mongo_queue as grading_queue
from services.exam.room_service import RoomService
from services.shared import redis_client

CASES = [
    {"input": "1 2", "expectedOutput": "3", "isSample": True},
    {"input": "10 5", "expectedOutput": "15"},
]
ALL_PASS = [{"stdout": "3", "stderr": "", "code": 0}, {"stdout": "15", "stderr": "", "code": 0}]


@pytest.fixture
def room():
    grading_queue.jobs().delete_many({"status": {"$in": ["queued", "running"]}})
    mentor = f"mentor-{uuid.uuid4().hex[:6]}"
    room_id = RoomService.create_room("Queue", mentor, False, 30, False, False, 5)["roomId"]
    question = {"id": "q1", "type": "coding", "title": "Add", "marks": 10, "allowedLanguages": ["python"], "testCases": CASES}
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "questions", json.dumps([question])]])
    RoomService.start_room(room_id, mentor)
    yield room_id
    grading_queue.jobs().delete_many({"meta.roomId": room_id})
    redis_client.delete_room(room_id)


@pytest.fixture
def client():
    app.testing = True
    with patch("api.routes.exam_routes._assert_student_account"):
        yield app.test_client()


def _submit(client, room_id, code="x", key=None, student="s1"):
    body = {"studentId": student, "questionId": "q1", "type": "coding", "marks": 10, "language": "python", "code": code}
    if key:
        body["submissionKey"] = key
    res = client.post(f"/api/exam/room/{room_id}/submit", json=body)
    return res.status_code, res.get_json()


def _status(client, room_id, job_id, student="s1"):
    res = client.get(f"/api/exam/room/{room_id}/grading/{job_id}?studentId={student}")
    return res.status_code, res.get_json()


def test_free_slot_grades_the_submission_inline(room, client):
    with patch.object(CompilerService, "execute_batch", return_value=ALL_PASS):
        code, data = _submit(client, room)
    assert code == 200 and data["status"] == "ok" and data["score"] == 10 and data["verdict"] == "Accepted"
    assert grading_queue.get_job(data["jobId"])["status"] == grading_queue.DONE


def test_full_slots_queue_the_submission_and_the_status_check_grades_it(room, client, monkeypatch):
    monkeypatch.setattr(grading_queue, "SLOTS", 0)
    code, data = _submit(client, room)
    assert code == 200 and data["status"] == "queued" and data["position"] == 0 and "score" not in data
    job_id = data["jobId"]

    _, still = _status(client, room, job_id)                     # slots still full: nothing graded
    assert still["status"] == "queued"

    monkeypatch.setattr(grading_queue, "SLOTS", 4)
    with patch.object(CompilerService, "execute_batch", return_value=ALL_PASS):
        code, done = _status(client, room, job_id)
    assert code == 200 and done["status"] == "ok" and done["score"] == 10 and done["job"] == "done"
    assert "code" not in done                                     # the status never echoes the program


def test_the_same_submission_sent_twice_is_one_job(room, client, monkeypatch):
    monkeypatch.setattr(grading_queue, "SLOTS", 0)
    _, first = _submit(client, room, key="click-1")
    _, again = _submit(client, room, key="click-1")
    assert first["jobId"] == again["jobId"]
    assert grading_queue.jobs().count_documents({"meta.roomId": room}) == 1


def test_a_newer_submission_replaces_an_older_waiting_one(room, client, monkeypatch):
    monkeypatch.setattr(grading_queue, "SLOTS", 0)
    _, old = _submit(client, room, code="old", key="a")
    _, new = _submit(client, room, code="new", key="b")
    assert grading_queue.get_job(old["jobId"])["status"] == grading_queue.SUPERSEDED
    _, status = _status(client, room, old["jobId"])
    assert status["status"] == "superseded" and status["supersededBy"] == new["jobId"]


def test_a_job_whose_worker_died_is_picked_up_again(room, client, monkeypatch):
    monkeypatch.setattr(grading_queue, "SLOTS", 0)
    _, data = _submit(client, room)
    past = datetime.now(timezone.utc) - timedelta(seconds=5)
    grading_queue.jobs().update_one({"_id": data["jobId"]}, {"$set": {"status": "running", "worker": "dead", "leaseUntil": past, "attempts": 1}})
    monkeypatch.setattr(grading_queue, "SLOTS", 4)
    with patch.object(CompilerService, "execute_batch", return_value=ALL_PASS):
        _, done = _status(client, room, data["jobId"])
    job = grading_queue.get_job(data["jobId"])
    assert done["status"] == "ok" and job["status"] == "done" and job["attempts"] == 2


def test_a_job_that_keeps_crashing_is_failed_after_the_last_attempt(room, client, monkeypatch):
    monkeypatch.setattr(grading_queue, "SLOTS", 0)
    _, data = _submit(client, room)
    monkeypatch.setattr(grading_queue, "SLOTS", 4)
    for _ in range(grading_queue.MAX_ATTEMPTS):
        with patch.object(CompilerService, "execute_batch", side_effect=RuntimeError("sandbox crashed")):
            grading_queue.drain(prefer_job_id=data["jobId"])
        grading_queue.jobs().update_one({"_id": data["jobId"], "status": "queued"}, {"$set": {"availableAt": datetime.now(timezone.utc)}})
    _, status = _status(client, room, data["jobId"])
    assert status["status"] == "error" and status["job"] == "failed"
    assert grading_queue.get_job(data["jobId"])["attempts"] == grading_queue.MAX_ATTEMPTS


def test_one_student_is_graded_one_job_at_a_time(room, client, monkeypatch):
    monkeypatch.setattr(grading_queue, "SLOTS", 0)
    _, data = _submit(client, room)
    serial = f"{room}|s1"
    grading_queue.locks().replace_one(
        {"_id": serial}, {"_id": serial, "owner": "other", "leaseUntil": datetime.now(timezone.utc) + timedelta(seconds=60)}, upsert=True)
    monkeypatch.setattr(grading_queue, "SLOTS", 4)
    try:
        with patch.object(CompilerService, "execute_batch", return_value=ALL_PASS) as run:
            _, status = _status(client, room, data["jobId"])
        job = grading_queue.get_job(data["jobId"])
        assert run.call_count == 0 and status["status"] == "queued" and job["attempts"] == 0   # waiting is free
    finally:
        grading_queue.locks().delete_one({"_id": serial})


def test_a_queued_submission_is_graded_even_if_the_exam_ended_meanwhile(room, client, monkeypatch):
    monkeypatch.setattr(grading_queue, "SLOTS", 0)
    _, data = _submit(client, room)
    redis_client.redis_cmd([["HSET", f"room:{room}", "status", "ended"]])
    monkeypatch.setattr(grading_queue, "SLOTS", 4)
    with patch.object(CompilerService, "execute_batch", return_value=ALL_PASS):
        _, done = _status(client, room, data["jobId"])
    assert done["status"] == "ok" and done["score"] == 10


def test_submitting_after_the_exam_ended_is_refused(room, client):
    redis_client.redis_cmd([["HSET", f"room:{room}", "status", "ended"]])
    code, data = _submit(client, room)
    assert code == 400 and "not live" in data["error"]


def test_another_student_cannot_read_a_submission(room, client, monkeypatch):
    monkeypatch.setattr(grading_queue, "SLOTS", 0)
    _, data = _submit(client, room)
    code, _ = _status(client, room, data["jobId"], student="s2")
    assert code == 404


def test_drain_endpoint_needs_the_secret(client, monkeypatch):
    monkeypatch.setenv("EXAM_GRADING_DRAIN_SECRET", "s3cret")
    assert client.post("/api/exam/grading/drain").status_code == 404
    res = client.post("/api/exam/grading/drain", headers={"X-Grading-Secret": "s3cret"})
    assert res.status_code == 200 and res.get_json()["status"] == "ok"


def test_a_burst_is_graded_exactly_once_each_with_few_slots(room, client, monkeypatch):
    """60 students submit at once with 3 grading slots: every submission is
    graded once, none twice, none lost, by submits and status checks alone."""
    import threading
    import time
    from concurrent.futures import ThreadPoolExecutor

    monkeypatch.setattr(grading_queue, "SLOTS", 3)
    calls, lock = [], threading.Lock()

    def slow_grader(language, code, inputs, *args, **kwargs):
        time.sleep(0.02)
        with lock:
            calls.append(code)
        return ALL_PASS

    students = [f"s{i}" for i in range(60)]
    with patch.object(CompilerService, "execute_batch", side_effect=slow_grader):
        with ThreadPoolExecutor(max_workers=16) as pool:
            first = list(pool.map(lambda s: _submit(client, room, code=f"code-{s}", key=f"k-{s}", student=s)[1], students))
        pending = {s: d for s, d in zip(students, first) if d.get("status") == "queued"}
        for _ in range(200):                     # students' status checks, with no outside worker
            if not pending:
                break
            for s, d in list(pending.items()):
                _, d = _status(client, room, d["jobId"], student=s)
                if d.get("status") != "queued":
                    pending.pop(s)
    assert not pending
    assert sorted(calls) == sorted(f"code-{s}" for s in students)          # each exactly once
    assert grading_queue.jobs().count_documents({"meta.roomId": room, "status": "done"}) == 60


def test_admin_settings_change_slots_live_without_redeploy(room, client, monkeypatch):
    """Slots stored by an administrator override the deployment default at once."""
    monkeypatch.setattr(grading_queue, "SLOTS", 4)
    try:
        grading_queue.update_settings({"slots": 0 + 1}, by="test")
        assert grading_queue.slots() == 1
        grading_queue.update_settings({"slots": None}, by="test")       # back to the default
        assert grading_queue.slots() == 4
        with pytest.raises(ValueError):
            grading_queue.update_settings({"slots": 500})
    finally:
        grading_queue._db()[grading_queue.SETTINGS_COLLECTION].delete_many({})
        grading_queue._settings_cache["at"] = 0.0


def test_turning_the_queue_off_runs_jobs_inline(room, client, monkeypatch):
    try:
        grading_queue.update_settings({"enabled": False}, by="test")
        monkeypatch.setattr(grading_queue, "SLOTS", 0)                  # would queue if the queue were on
        with patch.object(CompilerService, "execute_batch", return_value=ALL_PASS):
            code, data = _submit(client, room)
        assert code == 200 and data["score"] == 10 and "jobId" not in data
    finally:
        grading_queue._db()[grading_queue.SETTINGS_COLLECTION].delete_many({})
        grading_queue._settings_cache["at"] = 0.0
