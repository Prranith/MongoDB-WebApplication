"""An administrator runs somebody else's exam through the exam's own rules."""

from __future__ import annotations

from datetime import timedelta

import pytest

from codeleaf.common.errors import AppError, Conflict, NotFound, ValidationFailed
from codeleaf.contracts.events import ExamScheduled, ExamStarted, ParticipantReinstated
from codeleaf.contracts.exam import ExamOperations
from codeleaf.services.exam.tests.conftest import CODING, MCQ, ExamWorld


@pytest.fixture
def desk(world: ExamWorld) -> ExamOperations:
    return world.harness.container.resolve(ExamOperations)


def test_title_settings_and_schedule_follow_the_mentors_rules(world: ExamWorld, desk: ExamOperations) -> None:
    world.create()
    assert desk.rename(world.room, "  Finals   2026 ")["title"] == "Finals 2026"
    with pytest.raises(ValidationFailed):
        desk.rename(world.room, " ")
    changed = desk.update_settings(world.room, {"timed": True, "duration_minutes": 45, "fullscreen_required": True})
    assert changed["settings"]["durationMinutes"] == 45 and changed["settings"]["fullscreenRequired"] is True
    start = world.clock.now() + timedelta(hours=2)
    scheduled = desk.set_schedule(world.room, start_at=start, confirmed=True, tz_offset_minutes=330, tz_label="IST")
    assert scheduled["schedule"]["confirmed"] is True and world.events.of_type(ExamScheduled)
    assert desk.set_schedule(world.room, start_at=None, confirmed=False)["schedule"] is None
    world.start()
    with pytest.raises(ValidationFailed):   # the proctoring switches are fixed once it runs
        desk.update_settings(world.room, {"fullscreen_required": False})
    assert desk.update_settings(world.room, {"max_fullscreen_exits": 9})["settings"]["maxFullscreenExits"] == 9
    with pytest.raises(Conflict):
        desk.set_schedule(world.room, start_at=start, confirmed=True)


def test_start_now_overrides_a_schedule_and_is_announced_once(world: ExamWorld, desk: ExamOperations) -> None:
    world.create()
    desk.set_schedule(world.room, start_at=world.clock.now() + timedelta(days=1), confirmed=True,
                      tz_offset_minutes=330, tz_label="IST")
    started = desk.start(world.room)
    assert started["status"] == "live" and started["alreadyLive"] is False
    assert world.events.of_type(ExamStarted)[0].tz_label == "IST"
    assert desk.start(world.room)["alreadyLive"] is True
    assert len(world.events.of_type(ExamStarted)) == 1


def test_extending_a_running_exam_moves_its_end(world: ExamWorld, desk: ExamOperations) -> None:
    world.live_exam(timed=True, durationMinutes=30)
    student, _ = world.join()
    assert student.get(world.url("/status")).json()["durationMinutes"] == 30
    assert desk.extend(world.room, 15)["settings"]["durationMinutes"] == 45
    assert student.get(world.url("/status")).json()["durationMinutes"] == 45
    world.clock.advance(40 * 60)
    assert desk.exam(world.room)["status"] == "live"   # it would have been closed by now
    with pytest.raises(ValidationFailed) as refused:
        desk.extend(world.room, 300)
    assert refused.value.details["maximum"] == 255
    world.clock.advance(10 * 60)
    assert desk.exam(world.room)["status"] == "ended"
    with pytest.raises(Conflict):
        desk.extend(world.room, 5)


def test_only_a_running_timed_exam_can_be_extended(world: ExamWorld, desk: ExamOperations) -> None:
    world.create()
    with pytest.raises(Conflict) as waiting:
        desk.extend(world.room, 5)
    assert waiting.value.code == "EXAM_NOT_LIVE"
    world.start()
    with pytest.raises(Conflict) as untimed:
        desk.extend(world.room, 5)
    assert untimed.value.code == "EXAM_NOT_TIMED"


def test_locking_keeps_new_students_out(world: ExamWorld, desk: ExamOperations) -> None:
    world.live_exam()
    world.join()
    assert desk.set_locked(world.room, True)["lockedByMentor"] is True
    refused = world.client("late").post(world.url("/participants"),
                                        json={"name": "Late Comer", "rollNo": "21Z9", "branch": "cse"})
    assert refused.json()["error"]["code"] == "EXAM_LOCKED"
    assert desk.set_locked(world.room, False)["lockedByMentor"] is False
    world.join()


def test_participants_are_filtered_sorted_and_paged(world: ExamWorld, desk: ExamOperations) -> None:
    world.live_exam(MCQ, CODING)
    clients = [world.join(name=name) for name in ("Zoe Q", "Adam B", "Mia C")]
    clients[1][0].post(world.url("/submissions"), json={"questionId": "q1", "answer": {"selectedOptions": [1]}})
    page = desk.participants(world.room, sort="name", limit=2)
    assert [p["name"] for p in page["items"]] == ["Adam B", "Mia C"] and page["total"] == 3
    assert page["items"][0]["accountId"] and page["totals"]["participants"] == 3
    assert len(desk.participants(world.room, sort="name", limit=2, page=2)["items"]) == 1
    assert desk.participants(world.room, query="zoe")["total"] == 1
    desk.submit_for(world.room, clients[0][1])
    desk.remove_participant(world.room, clients[2][1], reason="", keep_score=False)
    by_state = {state: [p["name"] for p in desk.participants(world.room, state=state)["items"]]
                for state in ("active", "finished", "removed")}
    assert by_state == {"active": ["Adam B"], "finished": ["Zoe Q"], "removed": ["Mia C"]}
    for bad in ({"state": "asleep"}, {"sort": "height"}):
        with pytest.raises(ValidationFailed):
            desk.participants(world.room, **bad)


def test_remove_let_back_in_and_submit_for_a_student(world: ExamWorld, desk: ExamOperations) -> None:
    world.live_exam(MCQ)
    student, student_id = world.join()
    removed = desk.remove_participant(world.room, student_id, reason=" Used a  phone ", keep_score=True)
    assert removed["removed"]["reason"] == "Used a phone" and removed["removed"]["by"] == "admin"
    answer = {"questionId": "q1", "answer": {"selectedOptions": [1]}}
    refused = student.post(world.url("/submissions"), json=answer).json()["error"]
    assert refused["code"] == "PARTICIPANT_REMOVED" and refused["details"] == {"reason": "Used a phone", "by": "admin"}
    assert student.get(world.url("/status")).json()["me"]["removed"] == {"reason": "Used a phone", "by": "admin"}
    with pytest.raises(AppError):
        desk.submit_for(world.room, student_id)
    assert desk.reinstate_participant(world.room, student_id)["removed"] is None
    assert world.events.of_type(ParticipantReinstated)
    assert student.post(world.url("/submissions"), json=answer).status_code == 200
    assert desk.submit_for(world.room, student_id)["finished"] is True
    assert student.post(world.url("/submissions"), json=answer).json()["error"]["code"] == "ALREADY_SUBMITTED"
    assert desk.reinstate_participant(world.room, student_id)["finished"] is False   # and they can go on
    assert student.post(world.url("/submissions"), json=answer).status_code == 200


def test_submitting_for_a_student_grades_the_choices_they_saved(world: ExamWorld, desk: ExamOperations) -> None:
    world.live_exam(MCQ)
    student, student_id = world.join()
    student.post(world.url("/submissions"),
                 json={"questionId": "q1", "answer": {"selectedOptions": [1]}, "autosave": True})
    desk.submit_for(world.room, student_id)
    row = desk.results(world.room)["items"][0]
    assert (row["score"], row["answered"], row["correct"]) == (2, 1, 1)


def test_submissions_and_results_are_readable(world: ExamWorld, desk: ExamOperations) -> None:
    world.live_exam(MCQ)
    student, student_id = world.join()
    student.post(world.url("/submissions"), json={"questionId": "q1", "answer": {"selectedOptions": [1]}})
    seen = desk.submissions(world.room, student_id)
    assert seen["participant"]["studentId"] == student_id
    assert seen["items"][0]["questionId"] == "q1" and seen["items"][0]["questionTitle"]
    results = desk.results(world.room)
    assert results["items"][0]["rank"] == 1 and results["questionCount"] == 1 and results["exam"]["status"] == "live"
    for call in (lambda: desk.submissions(world.room, "0" * 12), lambda: desk.results("99999999999"),
                 lambda: desk.start("99999999999")):
        with pytest.raises(NotFound):
            call()
