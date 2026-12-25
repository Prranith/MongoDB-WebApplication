"""Joining, rejoining, capacity, the roster, removal, reinstatement and proctoring reactions."""

from __future__ import annotations

from codeleaf.contracts.events import ParticipantReinstated, UserDeleted, ViolationLimitReached
from codeleaf.contracts.proctoring import ViolationCounts
from codeleaf.services.exam.tests.conftest import MCQ, ExamWorld

JOIN = {"name": "Asha Rao", "rollNo": "21cs001", "branch": "cse"}


def test_join_normalises_the_form_and_rejoin_returns_the_same_seat(world: ExamWorld) -> None:
    world.create()
    student = world.client("s1")
    first = student.post(world.url("/participants"), json={**JOIN, "section": "b"})
    assert first.status_code == 201
    body = first.json()
    assert body["rejoined"] is False and body["participant"]["rollNo"] == "21CS001"
    assert body["participant"]["section"] == "B" and body["participant"]["branch"] == "CSE"
    again = student.post(world.url("/participants"), json={**JOIN, "branch": "ece"})
    assert again.status_code == 200 and again.json()["rejoined"] is True
    assert again.json()["participant"]["studentId"] == body["participant"]["studentId"]
    assert again.json()["participant"]["branch"] == "ECE"


def test_join_form_validation(world: ExamWorld) -> None:
    world.create()
    student = world.client("s1")
    for bad in ({**JOIN, "name": "A1"}, {**JOIN, "rollNo": "x"}, {**JOIN, "branch": ""}, {**JOIN, "section": "!!"}):
        assert student.post(world.url("/participants"), json=bad).status_code == 422, bad


def test_nobody_can_take_over_another_accounts_roll_number(world: ExamWorld) -> None:
    world.create()
    world.client("s1").post(world.url("/participants"), json=JOIN)
    thief = world.client("s2").post(world.url("/participants"), json=JOIN)       # same name and roll
    assert thief.status_code == 403 and thief.json()["error"]["code"] == "IDENTITY_MISMATCH"
    switch = world.client("s1").post(world.url("/participants"), json={**JOIN, "rollNo": "21CS999"})
    assert switch.status_code == 403 and switch.json()["error"]["code"] == "IDENTITY_MISMATCH"


def test_mentor_cannot_join_and_unknown_exams_are_404(world: ExamWorld) -> None:
    world.create()
    mentor = world.mentor.post(world.url("/participants"), json=JOIN)
    assert mentor.status_code == 403 and mentor.json()["error"]["code"] == "MENTOR_CANNOT_JOIN"
    assert world.client("s1").post("/api/v1/exams/99999999999/participants", json=JOIN).status_code == 404


def test_locked_exam_admits_only_returning_students(world: ExamWorld) -> None:
    world.create()
    returning, _ = world.join("s1", name="Asha Rao", roll="21CS001")
    world.mentor.post(world.url("/lock"))
    late = world.client("s2").post(world.url("/participants"), json={**JOIN, "rollNo": "21CS002", "name": "Bina"})
    assert late.status_code == 403 and late.json()["error"]["code"] == "EXAM_LOCKED"
    assert returning.post(world.url("/participants"), json=JOIN).status_code == 200


def test_ended_exam_is_closed_to_new_students(world: ExamWorld) -> None:
    world.create()
    world.start()
    world.mentor.post(world.url("/end"))
    late = world.client("s2").post(world.url("/participants"), json=JOIN)
    assert late.status_code == 403 and late.json()["error"]["code"] == "EXAM_LOCKED"


def test_capacity_is_enforced_atomically() -> None:
    world = ExamWorld(env={"EXAM_MAX_STUDENTS": "2"})
    world.create()
    world.join()
    world.join()
    full = world.client("s9").post(world.url("/participants"), json=JOIN)
    assert full.status_code == 409 and full.json()["error"]["code"] == "EXAM_FULL"
    assert world.mentor.get(world.url()).json()["participantCount"] == 2


def test_roster_pages_for_the_mentor_with_violations_and_states(world: ExamWorld) -> None:
    world.create()
    sids = []
    for _ in range(5):
        world.clock.advance(1)
        sids.append(world.join()[1])
    world.ledger.counted[(world.room, sids[0])] = ViolationCounts(fullscreen_exits=2)
    first = world.mentor.get(world.url("/participants?limit=2")).json()
    assert [p["studentId"] for p in first["items"]] == sids[:2] and first["total"] == 5
    assert first["items"][0]["violations"]["fullscreenExits"] == 2
    second = world.mentor.get(world.url(f"/participants?limit=2&cursor={first['nextCursor']}")).json()
    assert [p["studentId"] for p in second["items"]] == sids[2:4]
    world.mentor.delete(world.url(f"/participants/{sids[1]}"))
    removed = world.mentor.get(world.url("/participants?state=removed")).json()["items"]
    assert [p["studentId"] for p in removed] == [sids[1]]


def test_students_see_a_public_roster_without_scores(world: ExamWorld) -> None:
    world.create()
    student, _ = world.join()
    world.join()
    items = student.get(world.url("/participants")).json()["items"]
    assert len(items) == 2 and "score" not in items[0] and "violations" not in items[0]
    assert world.client("stranger").get(world.url("/participants")).status_code == 403


def test_removal_hides_the_paper_and_blocks_work_until_reinstated(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    student.post(world.url("/submissions"), json={"questionId": "q1", "answer": {"selectedOptions": [1]}})
    assert world.mentor.delete(world.url(f"/participants/{sid}")).status_code == 204
    view = student.get(world.url()).json()
    assert view["questions"] == [] and view["me"]["removed"]["reason"] == "Removed by mentor"
    blocked = student.post(world.url("/submissions"), json={"questionId": "q1", "answer": {"selectedOptions": [1]}})
    assert blocked.status_code == 403 and blocked.json()["error"]["code"] == "PARTICIPANT_REMOVED"
    rejoin = student.post(world.url("/participants"), json={"name": "Student A", "rollNo": "21A1", "branch": "cse"})
    assert rejoin.status_code == 403 and rejoin.json()["error"]["details"]["reason"] == "Removed by mentor"
    reinstated = world.mentor.post(world.url(f"/participants/{sid}/reinstate")).json()
    assert reinstated["removed"] is None and reinstated["score"] == 2
    assert [e.student_id for e in world.events.of_type(ParticipantReinstated)] == [sid]   # announced once
    assert not hasattr(world.ledger, "reset")   # proctoring clears the counts by observing the event
    assert len(student.get(world.url()).json()["questions"]) == 1


def test_remove_with_keep_score_keeps_the_score_visible(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    student.post(world.url("/submissions"), json={"questionId": "q1", "answer": {"selectedOptions": [1]}})
    world.mentor.delete(world.url(f"/participants/{sid}?keepScore=true"))
    row = world.mentor.get(world.url("/participants")).json()["items"][0]
    assert row["score"] == 2 and row["removed"]["keepScore"] is True
    assert world.mentor.delete(world.url("/participants/abcdefabcdef")).status_code == 404


def test_finish_is_idempotent_and_withdraw_removes_without_score(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    first = student.post(world.url(f"/participants/{sid}/finish")).json()
    again = student.post(world.url(f"/participants/{sid}/finish")).json()
    assert first["finished"] is True and first["finishedAt"] == again["finishedAt"]
    after = student.post(world.url("/submissions"), json={"questionId": "q1", "answer": {"selectedOptions": [1]},
                                                         "autosave": True})
    assert after.status_code == 409 and after.json()["error"]["code"] == "ALREADY_SUBMITTED"
    other, other_sid = world.join()
    assert other.post(world.url(f"/participants/{sid}/finish")).status_code == 404   # not their seat
    withdrawn = other.post(world.url(f"/participants/{other_sid}/withdraw"), json={"reason": "Left"}).json()
    assert withdrawn["removed"]["reason"] == "Left" and withdrawn["finished"] is True


def test_violation_limit_event_removes_the_student(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, sid = world.join()
    world.events.publish(ViolationLimitReached(room_id=world.room, student_id=sid, violation_type="copy_paste",
                                               reason="Too many copy/paste attempts"))
    me = student.get(world.url("/status")).json()["me"]
    assert me["removed"]["reason"] == "Too many copy/paste attempts" and me["finished"] is True


def test_user_deleted_purges_hosted_exams_and_unlinks_seats(world: ExamWorld) -> None:
    world.create()
    hosted = world.room
    world.client("other-mentor").post("/api/v1/exams", json={"title": "Other"})
    other_room = world.harness.mongo.database("codeleaf_exam")["exams"].find_one({"mentorId": "other-mentor"})["_id"]
    world.room = other_room
    student, _ = world.join("leaver")
    world.events.publish(UserDeleted(user_id="mentor-1"))
    world.events.publish(UserDeleted(user_id="leaver"))
    assert world.mentor.get(f"/api/v1/exams/{hosted}").status_code == 404
    seat = world.harness.mongo.database("codeleaf_exam")["participants"].find_one({"room": other_room})
    assert seat["accountId"].startswith("deleted:")
    assert student.get(world.url()).json()["role"] == "guest"
