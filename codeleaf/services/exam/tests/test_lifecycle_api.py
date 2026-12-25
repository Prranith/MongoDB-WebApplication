"""Creating exams, privacy of the paper, the lifecycle, schedules and settings over HTTP."""

from __future__ import annotations

import json
from datetime import datetime

from codeleaf.contracts.events import ExamEnded, ExamPurged, ExamScheduled, ExamStarted
from codeleaf.contracts.room_ids import RoomKind
from codeleaf.services.exam.tests.conftest import CODING, MCQ, ExamWorld


def test_every_exam_endpoint_needs_sign_in(world: ExamWorld) -> None:
    world.create()
    anonymous = world.harness.anonymous()
    assert anonymous.get(world.url()).status_code == 401
    assert anonymous.post("/api/v1/exams", json={"title": "x"}).json()["error"]["code"] == "AUTH_REQUIRED"


def test_create_allocates_a_number_and_registers_with_the_room_registry(world: ExamWorld) -> None:
    body = world.create(settings={"timed": True, "durationMinutes": 999})
    assert body["role"] == "mentor" and body["status"] == "waiting"
    assert body["settings"]["durationMinutes"] == 300
    assert world.registry.directories[RoomKind.EXAM].room_exists(world.room)


def test_create_with_a_reservation_uses_that_number_only_with_its_token(world: ExamWorld) -> None:
    reservation = world.registry.reserve(RoomKind.EXAM)
    spaced = f"{reservation.room_id[:3]} {reservation.room_id[3:7]} {reservation.room_id[7:]}"
    bad = world.mentor.post("/api/v1/exams", json={"title": "T", "roomId": spaced, "reservationToken": "nope"})
    assert bad.status_code == 409
    world.registry.tokens[reservation.room_id] = reservation.token
    ok = world.mentor.post("/api/v1/exams", json={"title": "T", "roomId": spaced,
                                                  "reservationToken": reservation.token})
    assert ok.status_code == 201 and ok.json()["roomId"] == reservation.room_id
    assert world.mentor.get(f"/api/v1/exams/{spaced}").status_code == 200   # spaced ids work in every URL


def test_allocation_retries_a_taken_number(world: ExamWorld) -> None:
    first = world.create()["roomId"]
    world.registry.queue = [first, "12345678901"]
    assert world.create()["roomId"] == "12345678901"


def test_students_get_no_paper_before_live_and_never_the_keys(world: ExamWorld) -> None:
    world.create()
    world.paper(MCQ, CODING)
    student, _ = world.join()
    waiting = student.get(world.url()).json()
    assert waiting["role"] == "participant" and waiting["questions"] == []
    world.start()
    live = student.get(world.url()).json()
    text = json.dumps(live)
    assert len(live["questions"]) == 2
    assert "correctOptions" not in text and "SECRET" not in text and "hidden-expected" not in text
    coding = live["questions"][1]["coding"]
    assert coding["sampleCases"] == [{"input": "1", "expectedOutput": "out:1"}]
    assert coding["templates"]["python"] == {"starterCode": "# start", "driverCode": "# driver"}
    guest = world.client("someone-else").get(world.url()).json()
    assert guest["role"] == "guest" and guest["questions"] == []
    mentor = world.mentor.get(world.url()).json()
    assert mentor["questions"][0]["mcq"]["correctOptions"] == [1]


def test_start_is_idempotent_and_publishes_once(world: ExamWorld) -> None:
    world.create(settings={"timed": True, "durationMinutes": 30})
    first = world.start(tzOffsetMinutes=330, tzLabel="IST")
    world.clock.advance(60)
    second = world.start()
    assert first["alreadyLive"] is False and second["alreadyLive"] is True
    assert first["startedAt"] == second["startedAt"]
    started = world.events.of_type(ExamStarted)
    assert len(started) == 1 and started[0].tz_label == "IST"


def test_only_the_mentor_controls_the_exam(world: ExamWorld) -> None:
    world.create()
    intruder = world.client("intruder")
    for method, path in [("post", "/start"), ("post", "/end"), ("post", "/lock"), ("patch", "/settings"),
                         ("put", "/questions"), ("delete", "")]:
        response = getattr(intruder, method)(world.url(path), **({"json": {}} if method in ("patch", "put") else {}))
        assert response.status_code == 403, (method, path)
        assert response.json()["error"]["code"] == "NOT_EXAM_MENTOR"


def test_pending_schedule_blocks_start_unless_overridden(world: ExamWorld) -> None:
    start_at = int(world.clock.timestamp()) + 3600
    world.create(schedule={"startAt": start_at})
    refused = world.mentor.post(world.url("/start"))
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "EXAM_SCHEDULED"
    assert refused.json()["error"]["details"]["scheduledStartAt"]
    started = world.start(overrideSchedule=True)
    assert started["status"] == "live"
    assert world.mentor.get(world.url()).json()["schedule"] is None


def test_confirmed_due_schedule_starts_on_any_read_at_the_scheduled_time(world: ExamWorld) -> None:
    world.create(settings={"timed": True, "durationMinutes": 60})
    start_at = int(world.clock.timestamp()) + 600
    response = world.mentor.put(world.url("/schedule"), json={"startAt": start_at * 1000, "confirmed": True})
    assert response.status_code == 200 and response.json()["schedule"]["confirmed"] is True
    assert len(world.events.of_type(ExamScheduled)) == 1
    student, _ = world.join()
    world.clock.advance(900)
    status = student.get(world.url("/status")).json()
    assert status["status"] == "live"
    view = world.mentor.get(world.url()).json()
    assert int(datetime.fromisoformat(view["startedAt"].replace("Z", "+00:00")).timestamp()) == start_at
    assert status["remainingSeconds"] in (3299, 3300)   # the wall clock carries a sub-second fraction
    assert len(world.events.of_type(ExamStarted)) == 1


def test_unconfirmed_past_schedule_never_auto_starts_and_start_drops_it(world: ExamWorld) -> None:
    world.create(schedule={"startAt": int(world.clock.timestamp()) + 120})
    world.clock.advance(300)
    assert world.mentor.get(world.url("/status")).json()["status"] == "waiting"
    assert world.start()["alreadyLive"] is False
    assert world.mentor.get(world.url()).json()["schedule"] is None


def test_editing_the_paper_withdraws_schedule_confirmation(world: ExamWorld) -> None:
    world.create()
    world.paper(MCQ)
    world.mentor.put(world.url("/schedule"), json={"startAt": int(world.clock.timestamp()) + 3600, "confirmed": True})
    same = world.paper(MCQ)
    assert same["schedule"]["confirmed"] is True                   # a no-op save keeps it
    changed = world.paper({**MCQ, "marks": 5})
    assert changed["schedule"]["confirmed"] is False


def test_schedule_only_before_start_and_within_bounds(world: ExamWorld) -> None:
    world.create()
    too_soon = world.mentor.put(world.url("/schedule"), json={"startAt": int(world.clock.timestamp()) + 10})
    assert too_soon.status_code == 422
    world.start()
    late = world.mentor.put(world.url("/schedule"), json={"startAt": int(world.clock.timestamp()) + 3600})
    assert late.status_code == 409 and late.json()["error"]["code"] == "EXAM_STARTED"


def test_settings_clamp_and_lock_once_live(world: ExamWorld) -> None:
    world.create()
    body = world.mentor.patch(world.url("/settings"), json={"durationMinutes": 0, "maxCopyPasteAttempts": 99}).json()
    assert body["settings"]["durationMinutes"] == 1 and body["settings"]["maxCopyPasteAttempts"] == 50
    world.start()
    assert world.mentor.patch(world.url("/settings"), json={"timed": True}).status_code == 422
    live = world.mentor.patch(world.url("/settings"), json={"maxFullscreenExits": 7, "revealHiddenFailures": True})
    assert live.status_code == 200 and live.json()["settings"]["maxFullscreenExits"] == 7
    world.mentor.post(world.url("/end"))
    ended = world.mentor.patch(world.url("/settings"), json={"maxFullscreenExits": 3})
    assert ended.status_code == 409 and ended.json()["error"]["code"] == "EXAM_ENDED"


def test_end_publishes_once_and_locks(world: ExamWorld) -> None:
    world.create()
    world.start()
    first = world.mentor.post(world.url("/end")).json()
    again = world.mentor.post(world.url("/end")).json()
    assert first["status"] == "ended" and first["locked"] is True and first["alreadyEnded"] is False
    assert again["alreadyEnded"] is True
    events = world.events.of_type(ExamEnded)
    assert len(events) == 1 and events[0].reason == "manual"
    assert world.mentor.post(world.url("/unlock")).status_code == 409


def test_lock_and_unlock(world: ExamWorld) -> None:
    world.create()
    assert world.mentor.post(world.url("/lock")).json()["locked"] is True
    assert world.mentor.post(world.url("/unlock")).json()["locked"] is False


def test_timed_exam_ends_on_the_first_read_after_the_deadline_exactly_once(world: ExamWorld) -> None:
    world.create(settings={"timed": True, "durationMinutes": 1})
    started = world.start()
    world.clock.advance(60 + 119)
    assert world.mentor.get(world.url("/status")).json()["status"] == "live"   # still inside the grace
    world.clock.advance(2)
    status = world.mentor.get(world.url("/status")).json()
    world.mentor.get(world.url())
    assert status["status"] == "ended"
    events = world.events.of_type(ExamEnded)
    assert len(events) == 1 and events[0].reason == "timer"
    started_at = datetime.fromisoformat(started["startedAt"].replace("Z", "+00:00"))
    assert (events[0].ended_at - started_at).total_seconds() == 60


def test_discard_only_while_waiting_but_force_purges_any_state(world: ExamWorld) -> None:
    world.create()
    world.start()
    refused = world.mentor.delete(world.url())
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "EXAM_STARTED"
    world.join()
    assert world.mentor.delete(world.url("?force=true")).status_code == 204
    assert world.mentor.get(world.url()).status_code == 404
    assert world.events.of_type(ExamPurged)[0].room_id == world.room
    db = world.harness.mongo.database("codeleaf_exam")
    assert db["participants"].count_documents({"room": world.room}) == 0


def test_discard_a_waiting_exam(world: ExamWorld) -> None:
    world.create()
    assert world.mentor.delete(world.url()).status_code == 204
    assert world.mentor.get(world.url()).status_code == 404


def test_question_media_is_validated_and_resolved(world: ExamWorld) -> None:
    world.create()
    bad = world.mentor.put(world.url("/questions"), json={"questions": [{**MCQ, "mediaIds": ["m1"]}]})
    assert bad.status_code == 422
    world.media.add("m1", world.room)
    view = world.paper({**MCQ, "mediaIds": ["m1"]})
    assert view["questions"][0]["media"][0]["url"] == "/api/v1/media/m1"


def test_media_policy_lets_the_mentor_upload_and_participants_view(world: ExamWorld) -> None:
    world.create()
    student, _ = world.join("student-x")
    policy = world.media.policies["exam"]
    from codeleaf.common.security import Principal

    mentor, pupil, stranger = (Principal(u, "", "") for u in ("mentor-1", "student-x", "nobody"))
    assert policy.can_upload(mentor, world.room) and not policy.can_upload(pupil, world.room)
    assert policy.can_view(pupil, world.room) and not policy.can_view(stranger, world.room)


def test_paper_validation_errors(world: ExamWorld) -> None:
    world.create()
    cases = [
        [{**MCQ, "mcq": {"options": ["only"], "correctOptions": [0]}}],
        [{**MCQ, "mcq": {"options": ["a", "b"], "correctOptions": [0, 1]}}],
        [{"id": "q", "type": "essay"}],
        [{"id": "q", "type": "coding", "coding": {"allowedLanguages": ["cobol"]}}],
        [MCQ, MCQ],
        [{"id": "q", "type": "mongo_query", "query": {"datasetIds": ["missing"]}}],
    ]
    for questions in cases:
        assert world.mentor.put(world.url("/questions"), json={"questions": questions}).status_code == 422, questions


def test_paper_versions_and_audit(world: ExamWorld) -> None:
    world.create()
    first = world.paper(MCQ)
    second = world.paper(MCQ, CODING)
    assert first["paperVersion"] != second["paperVersion"]
    assert second["changedQuestionIds"] == ["q2"]
    audit = world.mentor.get(world.url()).json()["paperAudit"]
    assert len(audit) == 2 and audit[-1]["questionCount"] == 2
