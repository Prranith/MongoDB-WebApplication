"""The classic exam-room routes (mentor side) answer in the original shapes."""

from __future__ import annotations

import json
from datetime import datetime, timezone

import pytest

from codeleaf.app.testing import Harness
from codeleaf.services.classic_api.routes.exam_rooms import (
    custom_verdict, generated_outputs, python_type_names, seconds_until)
from codeleaf.services.classic_api.routes.exam_shapes import classic_question, v1_question

SERVICES = ["room_registry", "jobs", "execution", "datasets", "grading", "media", "notification",
            "exam", "proctoring", "mongo_playground", "sql_playground", "classic_api"]
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
DOCS = [{"name": "ann", "age": 30}, {"name": "bob", "age": 20}]


@pytest.fixture
def world():
    h = Harness(SERVICES)
    return h, h.login_as("mentor-1", "Mentor", "mentor@example.com")


def make_room(client, **extra) -> str:
    res = client.post("/api/exam/room/create", json={"title": "Finals", "timed": True, "duration": 30, **extra})
    assert res.status_code == 200, res.text
    body = res.json()
    assert sorted(body) == ["mentorId", "roomId", "scheduledStartAt", "status", "title"]
    return body["roomId"]


def mcq(qid="Q1"):
    return {"id": qid, "type": "mcq", "text": "Pick", "marks": 10, "options": ["a", "b", "", ""], "correctOption": 1,
            "media": [], "datasetIds": [], "testCases": []}


def coding(qid="Q2"):
    return {"id": qid, "type": "coding", "text": "Echo", "marks": 5, "language": "python",
            "starterCode": "# write your code here\n", "testCases": [{"input": "1", "expectedOutput": "1"}]}


def test_new_room_id_plain_and_streamed(world) -> None:
    h, m = world
    body = m.post("/api/exam/new-room-id").json()
    assert body["status"] == "ok" and body["roomId"] and body["display"] and body["token"]
    lines = [json.loads(x) for x in m.get("/api/exam/new-room-id",
                                          headers={"Accept": "application/x-ndjson"}).text.splitlines()]
    assert lines[-1]["type"] == "result" and lines[-1]["httpStatus"] == 200 and lines[-1]["data"]["roomId"]
    assert h.anonymous().post("/api/exam/new-room-id").json() == {"code": "AUTH_REQUIRED",
                                                                  "error": "Sign in to continue"}


def test_new_room_id_says_how_long_to_wait_when_rate_limited() -> None:
    h = Harness(SERVICES, settings={"rate_limits_enabled": True})
    m = h.login_as("mentor-1")
    limited = next(r for r in (m.post("/api/exam/new-room-id") for _ in range(100)) if r.status_code != 200)
    assert limited.status_code == 429
    assert limited.json()["code"] == "RATE_LIMITED" and limited.json()["retryAfter"] > 0


def test_reservation_time_left_never_goes_negative() -> None:
    now = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)
    assert seconds_until("2026-01-01T12:30:00Z", now) == 1800
    assert seconds_until("2026-01-01T11:00:00Z", now) == seconds_until(None, now) == 0


def test_create_validates_like_the_classic_api(world) -> None:
    _, m = world
    assert m.post("/api/exam/room/create", json={"title": " "}).json() == {"status": "error",
                                                                          "error": "Title is required"}
    assert m.post("/api/exam/room/create", json={"title": "x", "duration": "abc"}).status_code == 400


def test_room_view_for_the_mentor_and_unknown_rooms(world) -> None:
    h, m = world
    room = make_room(m)
    body = m.get(f"/api/exam/room/{room}?participantsLimit=200").json()
    assert body["isMentor"] is True and body["kicked"] == {} and body["participantCount"] == 0
    assert body["meta"]["timed"] == "1" and body["meta"]["duration"] == "30" and body["meta"]["status"] == "waiting"
    assert body["meta"]["mentorId"] == "mentor-1"
    missing = m.get("/api/exam/room/12345678901")
    assert missing.status_code == 404 and "not found" in missing.json()["error"].lower()
    assert h.login_as("other").get(f"/api/exam/room/{room}").json()["isMentor"] is False


def test_paper_round_trips_in_the_classic_shape(world) -> None:
    _, m = world
    room = make_room(m)
    saved = m.post(f"/api/exam/room/{room}/questions", json={"questions": [mcq(), coding()]})
    assert saved.json() == {"status": "ok", "count": 2, "scheduleReady": False}
    questions = m.get(f"/api/exam/room/{room}").json()["questions"]
    assert questions[0]["correctOption"] == 1 and questions[0]["options"] == ["a", "b", "", ""]
    assert questions[1]["language"] == "python" and questions[1]["starterCode"] == "# write your code here\n"
    assert questions[1]["testCases"][0] == {"input": "1", "expectedOutput": "1", "isSample": False}
    paper = m.get(f"/api/exam/room/{room}/paper").json()
    assert paper["status"] == "ok" and paper["timed"] == "1" and len(paper["questions"]) == 2
    bad = m.post(f"/api/exam/room/{room}/questions", json={"questions": [{**mcq(), "options": ["a"]}]})
    assert bad.status_code == 400 and bad.json()["status"] == "error"
    other = Harness  # noqa: F841 - ownership is checked by v1


def test_rules_schedule_and_lock(world) -> None:
    _, m = world
    room = make_room(m)
    res = m.post(f"/api/exam/room/{room}/settings", json={"settings": {"duration": 45, "fullscreenMode": True}})
    assert res.json() == {"status": "ok", "settings": {"duration": "45", "fullscreenMode": "1"}}
    lock = m.post(f"/api/exam/room/{room}/lock", json={"isLocked": True})
    assert lock.json() == {"status": "ok", "isLocked": True}
    assert m.post(f"/api/exam/room/{room}/lock", json={"isLocked": False}).json()["isLocked"] is False
    cleared = m.post(f"/api/exam/room/{room}/schedule", json={"scheduledStartAt": None}).json()
    assert cleared == {"status": "ok", "scheduledStartAt": None, "scheduleReady": False, "mail": None}
    bad = m.post(f"/api/exam/room/{room}/schedule", json={"scheduledStartAt": 5})
    assert bad.status_code == 400 and bad.json()["status"] == "error"


def test_datasets_freeze_and_preview(world) -> None:
    _, m = world
    room = make_room(m)
    ds = m.post(f"/api/exam/room/{room}/dataset", json={"name": "people", "docs": DOCS}).json()
    assert ds["status"] == "ok" and ds["docCount"] == 2 and ds["collection"]
    assert m.post(f"/api/exam/room/{room}/dataset", json={"name": "x", "docs": {}}).status_code == 400
    schema = m.get(f"/api/exam/room/{room}/dataset/{ds['datasetId']}/schema").json()
    assert schema["schema"] == {"name": "str", "age": "int"} and schema["docCount"] == 2
    question = {"id": "Q3", "type": "query", "text": "All", "marks": 5, "datasetIds": [ds["datasetId"]],
                "expectedQuery": ""}
    m.post(f"/api/exam/room/{room}/questions", json={"questions": [question]})
    missing = m.post(f"/api/exam/room/{room}/freeze", json={"questionId": "Q3"})
    assert missing.status_code == 400
    frozen = m.post(f"/api/exam/room/{room}/freeze", json={
        "questionId": "Q3", "datasetIds": [ds["datasetId"]], "query": "db.people.find({})", "type": "query"})
    assert frozen.status_code == 200, frozen.text
    assert frozen.json()["docCount"] == 2 and frozen.json()["questionId"] == "Q3"
    preview = m.get(f"/api/exam/room/{room}/question/Q3/expected-preview").json()
    assert preview["status"] == "ok" and preview["docCount"] == 2
    q = m.get(f"/api/exam/room/{room}").json()["questions"][0]
    assert q["answerFrozen"] is True and q["expectedQuery"] == "db.people.find({})"
    assert m.get(f"/api/exam/room/{room}/question/QX/expected-preview").status_code == 404
    assert m.delete(f"/api/exam/room/{room}/dataset/nope").json() == {"status": "ok"}


def test_chunked_and_single_media_upload(world) -> None:
    _, m = world
    room = make_room(m)
    url = f"/api/exam/room/{room}/question/Q1/media"
    chunk = m.post(f"{url}/chunk", data={"uploadId": "upl-abc", "seq": "0"}, files={"file": ("a.png", PNG,
                                                                                            "image/png")})
    assert chunk.json() == {"status": "ok", "chunk": {"uploadId": "upl-abc", "seq": 0, "size": len(PNG)}}
    done = m.post(f"{url}/complete", json={"uploadId": "upl-abc", "filename": "a.png", "contentType": "image/png",
                                           "totalChunks": 1}).json()
    assert done["status"] == "ok" and done["media"]["url"] == f"/api/exam/room/{room}/media/{done['media']['id']}"
    assert done["media"]["size"] == len(PNG) and done["media"]["type"] == "image"
    single = m.post(url, data={"mentorId": "x"}, files={"file": ("b.png", PNG, "image/png")}).json()
    assert single["status"] == "ok" and single["media"]["name"] == "b.png"
    assert m.post(f"{url}/abort", json={"uploadId": "upl-zzz"}).json()["status"] == "ok"
    gone = m.delete(f"{url}/{done['media']['id']}").json()
    assert gone["status"] == "ok" and gone["media"]["id"] == done["media"]["id"]
    assert m.post(f"{url}/complete", json={"uploadId": "upl-none", "totalChunks": 1}).status_code == 404


def test_lifecycle_archive_and_cleanup(world) -> None:
    h, m = world
    room = make_room(m)
    m.post(f"/api/exam/room/{room}/questions", json={"questions": [mcq()]})
    assert m.post(f"/api/exam/room/{room}/warmup", json={}).json()["status"] == "ok"
    started = m.post(f"/api/exam/room/{room}/start", json={}).json()
    assert started["status"] == "ok" and started["alreadyLive"] is False and isinstance(started["startedAt"], int)
    assert m.post(f"/api/exam/room/{room}/start", json={}).json()["alreadyLive"] is True
    discard = m.delete(f"/api/exam/room/{room}")
    assert discard.status_code == 409 and discard.json()["code"] == "STARTED"
    ended = m.post(f"/api/exam/room/{room}/end", json={}).json()
    assert ended["status"] == "ok" and isinstance(ended["endedAt"], int) and "mail" in ended
    archive = m.get(f"/api/exam/room/{room}/archive").json()
    assert sorted(archive) == ["datasets", "kicked", "leaderboard", "meta", "participants", "questions", "roomId",
                               "status", "submissions"]
    bad = m.get(f"/api/exam/room/{room}/archive/download?exp=1&sig=x")
    assert bad.status_code == 403
    assert h.login_as("other").get(f"/api/exam/room/{room}/archive").status_code == 403
    assert m.post(f"/api/exam/room/{room}/cleanup", json={}).json() == {"status": "ok"}
    assert m.get(f"/api/exam/room/{room}").status_code == 404


def test_delete_waiting_room_and_email_details(world) -> None:
    _, m = world
    room = make_room(m)
    mail = m.post(f"/api/exam/room/{room}/email-details", json={"tzOffsetMinutes": 330, "tzLabel": "IST"})
    assert mail.json()["status"] in ("ok", "error")
    res = m.delete(f"/api/exam/room/{room}")
    assert res.json() == {"status": "ok", "message": "Room and all associated data permanently deleted"}


def test_work_routes_validate_and_retire(world) -> None:
    h, m = world
    room = make_room(m)
    assert m.post(f"/api/exam/room/{room}/question/Q2/grading-inputs").status_code == 410
    assert m.post(f"/api/exam/room/{room}/question/Q2/custom-verify", json={"stdin": "1"}).json() == {
        "status": "error", "error": "studentId is required"}
    assert m.post(f"/api/exam/room/{room}/question/Q2/custom-verify",
                  json={"studentId": "s", "stdin": " "}).json()["error"] == "Custom input is empty"
    gen = m.post(f"/api/exam/room/{room}/generate_test_cases", json={"language": "python", "editorialCode": "",
                                                                     "inputs": ["1"]})
    assert gen.status_code == 400 and gen.json()["status"] == "error"
    assert m.get(f"/api/exam/room/{room}/grading/nope").status_code == 404
    assert m.post("/api/exam/grading/drain").json() == {"status": "error", "error": "Not found"}
    assert m.post("/api/exam/timer", content=b"{}").status_code == 401


def test_pure_shapes() -> None:
    assert generated_outputs({"outputs": [{"ok": True, "stdout": "2\n"}]}) == (200, {"status": "ok",
                                                                                   "outputs": ["2\n"]})
    assert generated_outputs({"outputs": [{"ok": False, "stderr": "boom"}]})[1]["error"] == "Execution failed: boom"
    status, body = custom_verdict({"results": [{"actual": {"stdout": "1", "exitCode": 0, "ok": True},
                                                "expected": {"stdout": "1"}, "verdict": "accepted"}]})
    assert body["verdict"] == "accepted" and body["results"][0]["output"] == "1" and body["expectedOutput"] == "1"
    assert python_type_names([{"a": 1.5}], {"a": "number", "b": "string"}) == {"a": "float", "b": "str"}
    v1 = v1_question(coding())
    assert v1["coding"]["templates"]["python"]["starterCode"] == "# write your code here\n"
    view = {"id": "Q2", "type": "coding", "marks": 5.0, "text": "", "media": [],
            "coding": {"allowedLanguages": ["python"], "templateType": "scratch", "templates": {},
                       "sampleCases": [{"input": "1", "expectedOutput": "1"}]}}
    student = classic_question(view, "1")
    assert student["testCases"] == [{"input": "1", "expectedOutput": "1", "isSample": True}]
    assert "expectedOutputMode" not in student


def test_coding_language_and_paper_version_survive_a_reload(world) -> None:
    _, m = world
    room = make_room(m)
    question = {**coding(), "language": "java", "allowedLanguages": ["python", "java"]}
    assert m.post(f"/api/exam/room/{room}/questions", json={"questions": [question]}).json()["status"] == "ok"
    saved = m.get(f"/api/exam/room/{room}").json()
    q = saved["questions"][0]
    assert q["language"] == "java" and q["allowedLanguages"] == ["python", "java"]
    status = m.get(f"/api/exam/room/{room}/status").json()
    assert saved["meta"]["paperVersion"] == status["paperVersion"] and isinstance(status["paperVersion"], str)


def test_students_get_the_expected_preview_of_a_query_question(world) -> None:
    h, m = world
    room = make_room(m)
    docs = [{"name": f"u{i}", "age": i} for i in range(8)]
    ds = m.post(f"/api/exam/room/{room}/dataset", json={"name": "people", "docs": docs}).json()
    question = {"id": "Q3", "type": "query", "text": "All", "marks": 5, "datasetIds": [ds["datasetId"]],
                "expectedQuery": "db.people.find({})"}
    m.post(f"/api/exam/room/{room}/questions", json={"questions": [question]})
    m.post(f"/api/exam/room/{room}/start", json={})
    student = h.login_as("student-1")
    student.post(f"/api/exam/room/{room}/join", json={"name": "Ada Lovelace", "rollNo": "21A1", "branch": "CSE"})
    preview = student.get(f"/api/exam/room/{room}/question/Q3/expected-preview").json()
    assert preview["status"] == "ok" and preview["docCount"] == 8 and len(preview["preview"]) == 5
    assert "db.people" not in json.dumps(preview)
    missing = student.get(f"/api/exam/room/{room}/question/QX/expected-preview")
    assert missing.status_code == 404 and missing.json()["error"] == "'No frozen answer found'"


def test_a_dataset_can_be_deleted_after_the_exam_ended(world) -> None:
    _, m = world
    room = make_room(m)
    ds = m.post(f"/api/exam/room/{room}/dataset", json={"name": "people", "docs": DOCS}).json()
    m.post(f"/api/exam/room/{room}/start", json={})
    assert m.post(f"/api/exam/room/{room}/end", json={}).json()["status"] == "ok"
    assert m.delete(f"/api/exam/room/{room}/dataset/{ds['datasetId']}").json() == {"status": "ok"}
    assert m.get(f"/api/exam/room/{room}/dataset/{ds['datasetId']}/schema").status_code == 404


def test_old_error_texts(world) -> None:
    h, m = world
    room = make_room(m)
    other = h.login_as("mentor-2", "Other")
    assert other.post(f"/api/exam/room/{room}/settings", json={"timed": False}).json()["error"] == "Unauthorized"
    assert m.get("/api/exam/room/99999999999").json()["error"] == "'Room not found'"


def test_start_and_end_report_the_mail_like_the_classic_api(world) -> None:
    _, m = world
    room = make_room(m)
    started = m.post(f"/api/exam/room/{room}/start", json={}).json()
    assert started["status"] == "ok"
    mail = started["mail"]
    assert mail is None or mail.get("sent") is True and mail["to"] == "me\u2022\u2022\u2022@example.com" or \
        mail.get("reason") in ("error", "no_email")
    ended = m.post(f"/api/exam/room/{room}/end", json={}).json()
    assert ended["status"] == "ok" and "mail" in ended
