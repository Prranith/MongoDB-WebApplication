"""Scheduled starts, settings, discarding a paper and revealing failed hidden cases."""

import json
import time
import uuid
from unittest.mock import patch

import pytest

from api.index import app
from services.compiler.compiler_service import CompilerService
from services.exam.room_service import RoomService, ScheduledStartError
from services.leaderboard.leaderboard_service import LeaderboardService
from services.shared import redis_client
from services.shared.cache import get_cache_manager
from services.submission.submission_service import SubmissionService

client = app.test_client()
app.testing = True


def _mentor():
    return f"mentor-{uuid.uuid4().hex[:6]}"


def _room(**kwargs):
    mentor = kwargs.pop("mentor", None) or _mentor()
    args = dict(timed=True, duration=45, fullscreen=False, copypaste=False, exits=5)
    args.update(kwargs.pop("args", {}))
    room_id = RoomService.create_room("Rules", mentor, args["timed"], args["duration"], args["fullscreen"],
                                      args["copypaste"], args["exits"], **kwargs)["roomId"]
    return room_id, mentor


def _status(room_id):
    return RoomService.get_room_status(room_id)


@pytest.fixture
def cleanup():
    rooms = []
    yield rooms.append
    for room_id in rooms:
        redis_client.delete_room(room_id)


# ── Start never bypasses a schedule ─────────────────────────────────────────

@pytest.mark.parametrize("confirmed", [False, True])
def test_start_is_refused_while_a_schedule_is_pending_and_override_starts_now(cleanup, confirmed):
    start = int(time.time()) + 3600
    room_id, mentor = _room(scheduled_start_at=start)
    cleanup(room_id)
    if confirmed:
        RoomService.set_schedule(room_id, mentor, start, ready=True)
    with pytest.raises(ScheduledStartError) as refused:
        RoomService.start_room(room_id, mentor)
    assert refused.value.scheduled_at == start
    assert _status(room_id)["roomStatus"] == "waiting"           # students were not let in

    started = RoomService.start_room(room_id, mentor, override_schedule=True)
    assert started["alreadyLive"] is False
    status = _status(room_id)
    assert status["roomStatus"] == "live" and status["scheduledStartAt"] is None   # the schedule is gone


def test_a_stale_unconfirmed_schedule_does_not_block_starting(cleanup):
    start = int(time.time()) + 3600
    room_id, mentor = _room(scheduled_start_at=start)
    cleanup(room_id)
    with patch("time.time", return_value=start + 600):           # the time came and went, never confirmed
        assert RoomService.start_room(room_id, mentor)["alreadyLive"] is False


def test_starting_twice_does_not_restart_the_clock_and_an_ended_exam_stays_ended(cleanup):
    room_id, mentor = _room()
    cleanup(room_id)
    first = RoomService.start_room(room_id, mentor)
    with patch("time.time", return_value=time.time() + 120):
        again = RoomService.start_room(room_id, mentor)
    assert again == {"startedAt": first["startedAt"], "alreadyLive": True}
    RoomService.end_room(room_id, mentor)
    with pytest.raises(ValueError, match="ended"):
        RoomService.start_room(room_id, mentor)


def test_a_due_confirmed_schedule_wins_over_a_manual_start(cleanup):
    start = int(time.time()) + 3600
    room_id, mentor = _room(scheduled_start_at=start)
    cleanup(room_id)
    RoomService.set_schedule(room_id, mentor, start, ready=True)
    with patch("time.time", return_value=start + 90):
        result = RoomService.start_room(room_id, mentor)
    assert result == {"startedAt": start, "alreadyLive": True}    # the exam began at its scheduled time


def test_start_route_reports_a_pending_schedule_as_409(cleanup):
    start = int(time.time()) + 3600
    room_id, mentor = _room(scheduled_start_at=start)
    cleanup(room_id)
    with patch("services.auth.auth_service.current_user", return_value={"id": mentor, "email": "", "name": "M"}):
        res = client.post(f"/api/exam/room/{room_id}/start", json={})
        assert res.status_code == 409 and res.get_json()["code"] == "SCHEDULED" and res.get_json()["scheduledStartAt"] == start
        assert client.post(f"/api/exam/room/{room_id}/start", json={"overrideSchedule": True}).status_code == 200


def test_saving_the_paper_reports_whether_the_schedule_is_confirmed_and_students_see_the_same(cleanup):
    start = int(time.time()) + 3600
    room_id, mentor = _room(scheduled_start_at=start)
    cleanup(room_id)
    question = {"id": "q1", "type": "mcq", "text": "Q", "marks": 1, "options": ["a", "b"], "correctOption": 0}
    with patch("services.auth.auth_service.current_user", return_value={"id": mentor, "email": "", "name": "M"}):
        saved = client.post(f"/api/exam/room/{room_id}/questions", json={"mentorId": mentor, "questions": [question]}).get_json()
        assert saved["status"] == "ok" and saved["scheduleReady"] is False
        # A waiting student sees "not started" until the mentor confirms.
        assert str(RoomService.get_room(room_id, "", student_id="s1")["meta"]["scheduleReady"]) == "0"
        RoomService.set_schedule(room_id, mentor, start, ready=True)
        saved = client.post(f"/api/exam/room/{room_id}/questions", json={"mentorId": mentor, "questions": [question]}).get_json()
        assert saved["scheduleReady"] is True
        assert str(RoomService.get_room(room_id, "", student_id="s1")["meta"]["scheduleReady"]) == "1"


# ── Students only get the paper once the exam is live ───────────────────────

def test_students_do_not_receive_the_paper_before_the_exam_starts(cleanup):
    room_id, mentor = _room()
    cleanup(room_id)
    question = {"id": "q1", "type": "mcq", "text": "Secret question", "marks": 5, "options": ["a", "b"], "correctOption": 0}
    RoomService.save_questions(room_id, mentor, [question])
    assert RoomService.get_room(room_id, "", student_id="s1")["questions"] == []
    assert len(RoomService.get_room(room_id, mentor)["questions"]) == 1       # the mentor always sees it
    RoomService.start_room(room_id, mentor)
    live = RoomService.get_room(room_id, "", student_id="s1")["questions"]    # the cached waiting view was dropped
    assert [q["id"] for q in live] == ["q1"] and "correctOption" not in live[0]


# ── Everybody's clock runs from the exam's start ────────────────────────────

def test_a_late_joiner_has_less_time_left_not_a_fresh_window(cleanup):
    room_id, mentor = _room(args=dict(duration=60))
    cleanup(room_id)
    started = int(time.time()) - 20 * 60
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "status", "live", "startedAt", str(started)]])
    RoomService.join_room(room_id, "Late Student", "LATE001", "IT", "A")
    row = LeaderboardService.get_room_leaderboard(room_id)["leaderboard"][0]
    assert row["startedAt"] == started
    assert 39 * 60 <= row["remainingSeconds"] <= 40 * 60


# ── Settings ────────────────────────────────────────────────────────────────

def test_settings_are_clamped_and_apply_while_waiting(cleanup):
    room_id, mentor = _room()
    cleanup(room_id)
    stored = RoomService.set_settings(room_id, mentor, {
        "timed": False, "duration": 9999, "fullscreenMode": "1", "maxFullscreenExits": 0,
        "blockCopyPaste": True, "maxCopyPasteAttempts": 500, "revealHiddenFailures": True,
    })
    assert stored == {"timed": "0", "duration": "300", "fullscreenMode": "1", "maxFullscreenExits": "1",
                      "blockCopyPaste": "1", "maxCopyPasteAttempts": "50", "revealHiddenFailures": "1"}
    meta = RoomService.get_room(room_id, mentor)["meta"]
    assert meta["duration"] == "300" and meta["fullscreenMode"] == "1" and meta["revealHiddenFailures"] == "1"
    with pytest.raises(ValueError, match="number"):
        RoomService.set_settings(room_id, mentor, {"duration": "abc"})


def test_settings_need_an_existing_room_and_its_owner_and_never_create_a_ghost_room(cleanup):
    room_id, mentor = _room()
    cleanup(room_id)
    with pytest.raises(PermissionError):
        RoomService.set_settings(room_id, "someone-else", {"duration": 10})
    with pytest.raises(KeyError):
        RoomService.set_settings("99999999990", mentor, {"duration": 10})
    assert redis_client.room_exists("99999999990") is False


def test_once_live_only_the_server_read_settings_can_change(cleanup):
    room_id, mentor = _room()
    cleanup(room_id)
    RoomService.start_room(room_id, mentor)
    assert RoomService.set_settings(room_id, mentor, {"maxFullscreenExits": 9, "revealHiddenFailures": True}) == {
        "maxFullscreenExits": "9", "revealHiddenFailures": "1"}
    with pytest.raises(ValueError, match="cannot change"):
        RoomService.set_settings(room_id, mentor, {"duration": 10})
    RoomService.end_room(room_id, mentor)
    with pytest.raises(ValueError, match="ended"):
        RoomService.set_settings(room_id, mentor, {"maxFullscreenExits": 3})


def test_create_route_rejects_non_numeric_limits_instead_of_failing(cleanup):
    res = client.post("/api/exam/room/create", json={"title": "T", "mentorId": "m", "duration": "abc"})
    assert res.status_code == 400
    ok = client.post("/api/exam/room/create", json={"title": "T", "mentorId": "m", "duration": -5, "revealHiddenFailures": True})
    cleanup(ok.get_json()["roomId"])
    meta = RoomService.get_room(ok.get_json()["roomId"], "m")["meta"]
    assert meta["duration"] == "1" and meta["revealHiddenFailures"] == "1"


# ── Discarding a paper removes everything ───────────────────────────────────

def test_discarding_a_room_removes_media_members_caches_and_cannot_be_undone_by_a_late_save(cleanup):
    room_id, mentor = _room()
    db = redis_client.get_exam_db()
    RoomService.save_questions(room_id, mentor, [{"id": "q1", "type": "mcq", "text": "t", "marks": 1, "options": ["a", "b"], "correctOption": 0}])
    RoomService.join_room(room_id, "Some Student", "STU001", "IT", "A")
    # Image bytes that exist only in GridFS (no metadata row): the sweep must still find them.
    db["exam_question_media.files"].insert_one({"_id": "f1", "metadata": {"roomId": room_id}})
    db["exam_question_media.chunks"].insert_one({"_id": "c1", "files_id": "f1"})
    db["exam_question_media_uploads"].insert_one({"_id": "u1", "roomId": room_id, "uploadId": "x"})
    RoomService.get_room(room_id, "", student_id="s1")           # fills the student-view cache
    cache_key = f"exam:room-student-view:{room_id}"
    assert get_cache_manager(default_ttl_seconds=3).get(cache_key) is not None

    res = client.delete(f"/api/exam/room/{room_id}?mentorId={mentor}")     # mentorId in the query string works too
    assert res.status_code == 200
    assert db["rooms"].count_documents({"_id": room_id}) == 0
    assert db[redis_client.MEMBERS_COLLECTION].count_documents({"room": room_id}) == 0
    for name in ("exam_question_media.files", "exam_question_media.chunks", "exam_question_media_uploads", "exam_question_media_metadata"):
        assert db[name].count_documents({}) == 0, name
    assert get_cache_manager(default_ttl_seconds=3).get(cache_key) is None
    # A save that was still running when the room was deleted must not recreate it.
    redis_client.redis_cmd([["HSET", f"room:{room_id}", "questions", "[]"]])
    assert db["rooms"].count_documents({"_id": room_id}) == 0
    assert client.get(f"/api/exam/room/{room_id}/status").status_code == 404


def test_only_the_owner_can_discard(cleanup):
    room_id, mentor = _room()
    cleanup(room_id)
    assert client.delete(f"/api/exam/room/{room_id}?mentorId=intruder").status_code == 403
    assert redis_client.room_exists(room_id)


# ── Revealing failed hidden cases (off by default) ──────────────────────────

CASES = [
    {"input": "1", "expectedOutput": "1", "isSample": True},
    {"input": "SECRET-IN-1", "expectedOutput": "hidden-expected-aaaa"},
    {"input": "SECRET-IN-2", "expectedOutput": "hidden-expected-bbbb"},
]


def _coding_room(reveal):
    room_id, mentor = _room()
    RoomService.save_questions(room_id, mentor, [{"id": "q1", "type": "coding", "text": "t", "marks": 9, "testCases": CASES,
                                                  "allowedLanguages": ["python"], "templateType": "scratch"}])
    RoomService.set_settings(room_id, mentor, {"revealHiddenFailures": reveal})
    RoomService.start_room(room_id, mentor)
    return room_id


def _submit(room_id, student="s1", headers=None, outputs=("1\n", "wrong-one\n", "wrong-two\n")):
    runs = [{"stdout": out, "stderr": "", "code": 0} for out in outputs]
    with patch.object(CompilerService, "execute_batch", return_value=runs), patch("api.routes.exam_routes._assert_student_account"):
        res = client.post(f"/api/exam/room/{room_id}/submit", headers=headers or {}, json={
            "studentId": student, "questionId": "q1", "type": "coding", "marks": 9, "language": "python", "code": "x"})
    return res.get_json()


def test_hidden_cases_stay_private_unless_the_mentor_turns_the_reveal_on(cleanup):
    room_id = _coding_room(False)
    cleanup(room_id)
    data = _submit(room_id)
    assert all("detail" not in case for case in data["cases"])
    assert "hidden-expected" not in json.dumps(data) and "SECRET-IN" not in json.dumps(data)


def test_reveal_shows_clipped_outputs_of_the_first_failed_hidden_case_only_and_never_the_input(cleanup):
    room_id = _coding_room(True)
    cleanup(room_id)
    data = _submit(room_id)
    hidden = [case for case in data["cases"] if case["kind"] == "hidden"]
    assert hidden[0]["detail"] == {"expected": "hidden-expected-aaaa", "stdout": "wrong-one", "truncated": False}
    assert "detail" not in hidden[1]                                    # only the first failure per submit
    assert "SECRET-IN" not in json.dumps(data)                          # inputs are never revealed
    # at most MAX_HIDDEN_REVEALS reveals per question, even across autosaves
    for _ in range(SubmissionService.MAX_HIDDEN_REVEALS - 1):
        assert any("detail" in case for case in _submit(room_id)["cases"])
    assert not any("detail" in case for case in _submit(room_id)["cases"])


def test_the_reveal_is_clipped_and_stored_submissions_never_contain_it(cleanup):
    room_id = _coding_room(True)
    cleanup(room_id)
    data = _submit(room_id, outputs=("1\n", "x" * 5000, "y"))
    detail = next(case["detail"] for case in data["cases"] if "detail" in case)
    assert len(detail["stdout"]) <= SubmissionService.REVEAL_CHARS and detail["truncated"] is True
    stored = redis_client.redis_one(["HGET", f"room:{room_id}", "submissions:s1"])
    assert "detail" not in stored and "hidden-expected" not in stored


def test_run_never_reveals_hidden_data_even_with_the_setting_on(cleanup):
    room_id = _coding_room(True)
    cleanup(room_id)
    runs = [{"stdout": "1\n", "stderr": "", "code": 0}]
    with patch.object(CompilerService, "execute_batch", return_value=runs):
        result = SubmissionService.run_sample_cases(room_id, "q1", "python", "x")
    assert [case["kind"] for case in result["cases"]] == ["sample"]
    assert "detail" not in json.dumps(result) and "hidden-expected" not in json.dumps(result)


def test_a_replayed_submit_is_scoped_to_the_student_and_never_carries_the_reveal(cleanup):
    room_id = _coding_room(True)
    cleanup(room_id)
    headers = {"X-Idempotency-Key": uuid.uuid4().hex}
    alice = _submit(room_id, student="alice", headers=headers)
    assert any("detail" in case for case in alice["cases"])
    # Another student re-using the same key is graded afresh, not handed Alice's response.
    mallory = _submit(room_id, student="mallory", headers=headers, outputs=("1\n", "m-wrong\n", "m-wrong2\n"))
    assert next(case["detail"]["stdout"] for case in mallory["cases"] if "detail" in case) == "m-wrong"
    # The same student retrying gets the recorded answer, without the optional detail.
    retry = _submit(room_id, student="alice", headers=headers)
    assert retry["score"] == alice["score"] and not any("detail" in case for case in retry["cases"])


def test_a_hidden_only_error_message_is_not_shared(cleanup):
    leaky = [{"stdout": "", "stderr": "ValueError: HIDDEN-IN-1", "code": 1}]
    only_hidden = SubmissionService._case_entries("python", [{"input": "z", "expectedOutput": "z"}], leaky)
    assert only_hidden["error"] == ""
    with_sample = SubmissionService._case_entries(
        "python", [{"input": "a", "expectedOutput": "a", "isSample": True}, {"input": "b", "expectedOutput": "b"}], leaky * 2)
    assert with_sample["error"] == "ValueError: HIDDEN-IN-1"            # same error on a visible sample: safe to show once


def test_an_autosave_cannot_reset_the_reveal_budget_by_claiming_another_question_type(cleanup):
    room_id = _coding_room(True)
    cleanup(room_id)
    for _ in range(SubmissionService.MAX_HIDDEN_REVEALS):
        assert any("detail" in case for case in _submit(room_id)["cases"])
    # An autosave that lies about the type is stored as the question's own type.
    for claimed in ("query", "mcq", "sql"):
        with patch("api.routes.exam_routes._assert_student_account"):
            client.post(f"/api/exam/room/{room_id}/submit", json={
                "studentId": "s1", "questionId": "q1", "type": claimed, "marks": 9, "isAutoSave": True, "query": "x", "selectedOption": 0})
        assert not any("detail" in case for case in _submit(room_id)["cases"])


def test_concurrent_submits_cannot_exceed_the_reveal_budget(cleanup):
    from concurrent.futures import ThreadPoolExecutor

    room_id = _coding_room(True)
    cleanup(room_id)
    runs = [{"stdout": out, "stderr": "", "code": 0} for out in ("1\n", "wrong-one\n", "wrong-two\n")]

    def submit(_):
        return client.post(f"/api/exam/room/{room_id}/submit", json={
            "studentId": "s1", "questionId": "q1", "type": "coding", "marks": 9, "language": "python", "code": "x"}).get_json()

    # Patch once around the pool: patching from several threads would unwind out of order and leak.
    with patch.object(CompilerService, "execute_batch", return_value=runs), patch("api.routes.exam_routes._assert_student_account"):
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(submit, range(8)))
        # One student's submissions are graded one at a time, so an overlapping
        # Submit can come back "queued"; the browser then follows its status.
        for index, data in enumerate(results):
            for _ in range(20):
                if data.get("status") != "queued":
                    break
                data = client.get(f"/api/exam/room/{room_id}/grading/{data['jobId']}?studentId=s1").get_json()
            results[index] = data
    revealed = sum(1 for data in results if any("detail" in case for case in data["cases"]))
    assert revealed == SubmissionService.MAX_HIDDEN_REVEALS


def test_a_reveal_is_not_used_up_by_a_submit_that_has_no_failed_hidden_case(cleanup):
    room_id = _coding_room(True)
    cleanup(room_id)
    for _ in range(5):
        assert not any("detail" in case for case in _submit(room_id, outputs=("1\n", "hidden-expected-aaaa\n", "hidden-expected-bbbb\n"))["cases"])
    assert any("detail" in case for case in _submit(room_id)["cases"])


def test_the_reveal_does_not_show_output_that_repeats_the_hidden_input(cleanup):
    room_id = _coding_room(True)
    cleanup(room_id)
    data = _submit(room_id, outputs=("1\n", "SECRET-IN-1\n", "wrong\n"))
    shown = next(case["detail"] for case in data["cases"] if "detail" in case)
    assert "SECRET-IN" not in json.dumps(data) and shown["expected"] == "hidden-expected-aaaa"


def test_discard_is_refused_once_the_exam_has_started(cleanup):
    room_id, mentor = _room()
    cleanup(room_id)
    RoomService.start_room(room_id, mentor)
    with patch("services.auth.auth_service.current_user", return_value={"id": mentor, "email": "", "name": "M"}):
        res = client.delete(f"/api/exam/room/{room_id}")
        assert res.status_code == 409 and res.get_json()["code"] == "STARTED"
        assert redis_client.room_exists(room_id)
        assert client.delete(f"/api/exam/room/{room_id}/cleanup").status_code == 200   # ending and cleaning up still works
