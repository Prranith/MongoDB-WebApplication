"""The mentor's own exam list ("Your exams") and the manual email request."""

from __future__ import annotations

from codeleaf.contracts.events import ExamEmailRequested, ExamEnded
from codeleaf.services.exam.tests.conftest import MCQ, ExamWorld


def _make(world: ExamWorld, title: str) -> str:
    world.create(title=title)
    world.clock.advance(1)   # distinct creation times
    return world.room


def test_list_returns_only_my_exams_newest_first(world: ExamWorld) -> None:
    first, second = _make(world, "First"), _make(world, "Second")
    other = world.client("mentor-2")
    assert other.post("/api/v1/exams", json={"title": "Not mine"}).status_code == 201

    body = world.mentor.get("/api/v1/exams", params={"mine": "true"}).json()

    assert [item["roomId"] for item in body["items"]] == [second, first]
    assert body["total"] == 2 and body["nextCursor"] is None
    item = body["items"][0]
    assert item["title"] == "Second" and item["status"] == "waiting" and item["questionCount"] == 0
    assert item["scheduleConfirmed"] is False and "createdAt" in item
    assert other.get("/api/v1/exams").json()["total"] == 1


def test_list_pages_with_a_cursor(world: ExamWorld) -> None:
    rooms = [_make(world, f"Exam {i}") for i in range(5)]
    seen: list[str] = []
    cursor = None
    while True:
        params = {"limit": 2, **({"cursor": cursor} if cursor else {})}
        body = world.mentor.get("/api/v1/exams", params=params).json()
        assert body["total"] == 5 and len(body["items"]) <= 2
        seen += [item["roomId"] for item in body["items"]]
        cursor = body["nextCursor"]
        if not cursor:
            break
    assert seen == list(reversed(rooms))


def test_list_filters_by_status(world: ExamWorld) -> None:
    waiting = _make(world, "Waiting")
    live = _make(world, "Live")
    world.paper(MCQ)
    world.start()
    ended = _make(world, "Ended")
    world.paper(MCQ)
    world.start()
    assert world.mentor.post(world.url("/end")).status_code == 200

    def rooms(status: str) -> list[str]:
        return [i["roomId"] for i in world.mentor.get("/api/v1/exams", params={"status": status}).json()["items"]]

    assert rooms("waiting") == [waiting]
    assert rooms("live") == [live]
    assert rooms("ended") == [ended]
    assert rooms("active") == [live, waiting]
    assert rooms("ended,waiting") == [ended, waiting]


def test_list_applies_a_due_timer_end(world: ExamWorld) -> None:
    world.live_exam(MCQ, timed=True, durationMinutes=5)
    world.clock.advance(5 * 60 + 200)

    [item] = world.mentor.get("/api/v1/exams").json()["items"]

    assert item["status"] == "ended" and item["endReason"] == "timer"
    assert world.events.of_type(ExamEnded)


def test_list_rejects_bad_filters_and_needs_sign_in(world: ExamWorld) -> None:
    bad = world.mentor.get("/api/v1/exams", params={"status": "paused"})
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "VALIDATION_FAILED"
    assert world.mentor.get("/api/v1/exams", params={"mine": "false"}).status_code == 422
    assert world.mentor.get("/api/v1/exams", params={"cursor": "%%%"}).status_code == 422
    assert world.harness.anonymous().get("/api/v1/exams").status_code == 401


def test_email_request_publishes_an_event_for_the_notification_service(world: ExamWorld) -> None:
    world.create()

    response = world.mentor.post(world.url("/emails"), json={"kind": "details", "tzOffsetMinutes": 330,
                                                             "tzLabel": "IST"})

    assert response.status_code == 202
    body = response.json()
    assert body["roomId"] == world.room and body["kind"] == "details" and body["requestId"]
    [event] = world.events.of_type(ExamEmailRequested)
    assert (event.room_id, event.mentor_id, event.kind) == (world.room, "mentor-1", "details")
    assert (event.tz_offset_minutes, event.tz_label, event.request_id) == (330, "IST", body["requestId"])


def test_results_email_only_after_the_exam_ended(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    early = world.mentor.post(world.url("/emails"), json={"kind": "results"})
    assert early.status_code == 409 and early.json()["error"]["code"] == "EXAM_NOT_ENDED"

    world.mentor.post(world.url("/end"))
    assert world.mentor.post(world.url("/emails"), json={"kind": "results"}).status_code == 202
    assert [e.kind for e in world.events.of_type(ExamEmailRequested)] == ["results"]


def test_email_request_is_for_the_mentor_only_and_validated(world: ExamWorld) -> None:
    world.create()
    student, _ = world.join()
    assert student.post(world.url("/emails"), json={"kind": "details"}).status_code == 403
    assert world.mentor.post(world.url("/emails"), json={"kind": "spam"}).status_code == 422
    assert world.mentor.post("/api/v1/exams/99999999999/emails", json={}).status_code == 404
    assert not world.events.of_type(ExamEmailRequested)


def test_email_requests_are_rate_limited() -> None:
    world = ExamWorld(settings={"rate_limits_enabled": True})
    world.create()
    codes = [world.mentor.post(world.url("/emails"), json={}).status_code for _ in range(4)]
    assert codes == [202, 202, 202, 429]
