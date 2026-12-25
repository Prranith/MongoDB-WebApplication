"""Leaderboard, archive, signed download links, and the directory/admin contracts."""

from __future__ import annotations

import json

from codeleaf.common.ids import hmac_hex
from codeleaf.contracts.events import ExamEnded
from codeleaf.contracts.exam import ExamAdmin, ExamDirectory
from codeleaf.contracts.proctoring import ViolationCounts
from codeleaf.services.exam.tests.conftest import CODING, MCQ, ExamWorld

PY = {"language": "python"}


def _scored_room(world: ExamWorld) -> dict[str, str]:
    """Four students: B=11 (first), A=11 (later), C=2, D=0."""
    world.live_exam(MCQ, CODING)
    clients, sids = {}, {}
    for letter, roll in (("A", "21A10"), ("B", "21A2"), ("C", "21A1"), ("D", "21A3")):
        clients[letter], sids[letter] = world.join(f"user-{letter}", name=f"Student {letter}", roll=roll)
    plan = [("B", "q1", {"selectedOptions": [1]}), ("B", "q2", {"code": "pass", **PY}),
            ("A", "q1", {"selectedOptions": [1]}), ("A", "q2", {"code": "pass", **PY}),
            ("C", "q1", {"selectedOptions": [1]})]
    for letter, qid, answer in plan:
        world.clock.advance(1)
        response = clients[letter].post(world.url("/submissions"), json={"questionId": qid, "answer": answer})
        assert response.status_code == 200, response.text
    world.clock.advance(3)   # past the leaderboard cache
    return sids


def test_leaderboard_shares_ranks_on_ties_and_orders_them_by_earliest_finish(world: ExamWorld) -> None:
    sids = _scored_room(world)
    board = world.mentor.get(world.url("/leaderboard")).json()
    assert [(r["studentId"], r["rank"]) for r in board["items"]] == [
        (sids["B"], 1), (sids["A"], 1), (sids["C"], 3), (sids["D"], 4)]
    assert board["maxScore"] == 11 and board["questionCount"] == 2 and board["total"] == 4
    assert board["items"][0]["score"] == 11


def test_leaderboard_paging_search_and_roll_sort(world: ExamWorld) -> None:
    sids = _scored_room(world)
    first = world.mentor.get(world.url("/leaderboard?limit=2")).json()
    assert first["hasMore"] is True and len(first["items"]) == 2
    second = world.mentor.get(world.url(f"/leaderboard?limit=2&cursor={first['nextCursor']}")).json()
    assert [r["studentId"] for r in second["items"]] == [sids["C"], sids["D"]] and second["hasMore"] is False
    offset = world.mentor.get(world.url("/leaderboard?offset=3")).json()
    assert [r["studentId"] for r in offset["items"]] == [sids["D"]]
    rolls = world.mentor.get(world.url("/leaderboard?sort=roll")).json()
    assert [r["rollNo"] for r in rolls["items"]] == ["21A1", "21A2", "21A3", "21A10"]
    found = world.mentor.get(world.url("/leaderboard?q=student c")).json()
    assert found["total"] == 1 and found["items"][0]["rank"] == 3
    assert world.mentor.get(world.url("/leaderboard?sort=name")).status_code == 422
    assert world.mentor.get(world.url("/leaderboard?cursor=garbage")).status_code == 422


def test_leaderboard_visibility_and_violations(world: ExamWorld) -> None:
    sids = _scored_room(world)
    world.ledger.counted[(world.room, sids["B"])] = ViolationCounts(fullscreen_exits=1, copy_paste_attempts=2)
    mentor_row = world.mentor.get(world.url("/leaderboard")).json()["items"][0]
    assert mentor_row["violations"]["copyPasteAttempts"] == 2
    student_row = world.client("user-A").get(world.url("/leaderboard")).json()["items"][0]
    assert "violations" not in student_row
    assert world.client("stranger").get(world.url("/leaderboard")).status_code == 403


def test_removed_students_rank_last_with_zero_unless_score_kept(world: ExamWorld) -> None:
    sids = _scored_room(world)
    world.mentor.delete(world.url(f"/participants/{sids['B']}"))
    world.mentor.delete(world.url(f"/participants/{sids['A']}?keepScore=true"))
    world.clock.advance(3)
    rows = world.mentor.get(world.url("/leaderboard")).json()["items"]
    by_id = {r["studentId"]: r for r in rows}
    assert by_id[sids["A"]]["score"] == 11 and by_id[sids["A"]]["rank"] == 1
    assert by_id[sids["B"]]["score"] == 0 and by_id[sids["B"]]["removed"] is True
    assert by_id[sids["B"]]["rank"] == by_id[sids["D"]]["rank"] == 3   # no head start from old submissions


def test_leaderboard_is_cached_briefly(world: ExamWorld) -> None:
    world.live_exam(MCQ)
    student, _ = world.join()
    assert world.mentor.get(world.url("/leaderboard")).json()["items"][0]["score"] == 0
    student.post(world.url("/submissions"), json={"questionId": "q1", "answer": {"selectedOptions": [1]}})
    assert world.mentor.get(world.url("/leaderboard")).json()["items"][0]["score"] == 0
    world.clock.advance(3)
    assert world.mentor.get(world.url("/leaderboard")).json()["items"][0]["score"] == 2


def test_archive_is_complete_and_mentor_only(world: ExamWorld) -> None:
    sids = _scored_room(world)
    world.mentor.post(world.url("/end"))
    archive = world.mentor.get(world.url("/archive")).json()
    assert archive["exam"]["status"] == "ended" and len(archive["questions"]) == 2
    assert archive["questions"][1]["coding"]["testCases"][1]["expectedOutput"] == "hidden-expected-a"
    assert len(archive["participants"]) == 4 and archive["leaderboard"][0]["studentId"] == sids["B"]
    assert {s["questionId"] for s in archive["submissions"][sids["A"]]} == {"q1", "q2"}
    assert world.client("user-A").get(world.url("/archive")).status_code == 403


def test_signed_download_link_needs_no_sign_in_and_expires(world: ExamWorld) -> None:
    _scored_room(world)
    exp = int(world.clock.timestamp()) + 3600
    sig = hmac_hex("test-secret", f"exam-archive:{world.room}:{exp}")
    anonymous = world.harness.anonymous()
    ok = anonymous.get(world.url(f"/archive/download?exp={exp}&sig={sig}"))
    assert ok.status_code == 200 and "attachment" in ok.headers["content-disposition"]
    assert ok.headers["cache-control"] == "no-store" and json.loads(ok.content)["exam"]["roomId"] == world.room
    bad = anonymous.get(world.url(f"/archive/download?exp={exp}&sig={'0' * 64}"))
    assert bad.status_code == 403 and bad.json()["error"]["code"] == "LINK_INVALID"
    world.clock.advance(3601)
    assert anonymous.get(world.url(f"/archive/download?exp={exp}&sig={sig}")).status_code == 403


def test_directory_contract(world: ExamWorld) -> None:
    sids = _scored_room(world)
    world.ledger.counted[(world.room, sids["C"])] = ViolationCounts(fullscreen_exits=4, copy_paste_attempts=1)
    directory: ExamDirectory = world.harness.container.resolve(ExamDirectory)
    summary = directory.summary(world.room)
    assert summary.status == "live" and summary.participant_count == 4 and summary.question_count == 2
    assert summary.total_marks == 11 and summary.question_types == ("mcq", "coding")
    assert summary.languages == ("python",)
    assert directory.summary("00000000000") is None
    assert directory.proctoring_policy(world.room).max_fullscreen_exits == 5
    assert directory.participant(world.room, sids["A"]).account_id == "user-A"
    assert directory.is_mentor(world.room, "mentor-1") and not directory.is_mentor(world.room, "user-A")
    assert directory.is_participant_account(world.room, "user-A")
    results = directory.results(world.room)
    assert results.max_score == 11 and [r.student_id for r in results.rows][:2] == [sids["B"], sids["A"]]
    row_c = next(r for r in results.rows if r.student_id == sids["C"])
    assert (row_c.fullscreen_exits, row_c.copy_paste_attempts) == (4, 1)


def test_admin_contract(world: ExamWorld) -> None:
    _scored_room(world)
    admin: ExamAdmin = world.harness.container.resolve(ExamAdmin)
    listed = admin.list_exams(status="live")
    assert [e["roomId"] for e in listed] == [world.room] and listed[0]["totalMarks"] == 11
    detail = admin.exam_detail(world.room, limit=2)
    assert detail["total"] == 4 and len(detail["participants"]) == 2
    assert admin.exam_detail("00000000000") is None
    assert admin.stats()["live"] == 1 and admin.stats()["participants"] == 4
    assert admin.exams_of_user("mentor-1")["hosted"][0]["roomId"] == world.room
    assert admin.exams_of_user("user-A")["joined"][0]["score"] == 11
    ended = admin.force_end(world.room, actor="admin-1")
    assert ended["status"] == "ended" and ended["alreadyEnded"] is False
    assert world.events.of_type(ExamEnded)[-1].reason == "admin"
    admin.purge(world.room, actor="admin-1")
    assert world.mentor.get(world.url()).status_code == 404


def test_admin_detail_carries_answers_violations_and_room_totals(world: ExamWorld) -> None:
    sids = _scored_room(world)
    world.ledger.counted[(world.room, sids["C"])] = ViolationCounts(fullscreen_exits=4, copy_paste_attempts=1)
    admin: ExamAdmin = world.harness.container.resolve(ExamAdmin)

    listed = admin.list_exams()[0]
    assert (listed["answered"], listed["removed"]) == (5, 0)
    assert listed["fullscreenRequired"] in (True, False) and "blockCopyPaste" in listed

    detail = admin.exam_detail(world.room, limit=3)
    shown = detail["participants"]
    assert [p["score"] for p in shown] == [11, 11, 2]  # highest score first
    assert {shown[0]["studentId"], shown[1]["studentId"]} == {sids["A"], sids["B"]}
    by_id = {p["studentId"]: p for p in shown}
    assert {s["questionId"] for s in by_id[sids["A"]]["submissions"]} == {"q1", "q2"}
    code = next(s for s in by_id[sids["A"]]["submissions"] if s["questionId"] == "q2")
    assert code["answer"]["code"] == "pass" and code["graded"]["score"] is not None
    assert by_id[sids["C"]]["violations"]["fullscreenExits"] == 4 and by_id[sids["C"]]["accountId"] == "user-C"
    joined = admin.exams_of_user("user-A")["joined"][0]
    assert (joined["name"], joined["answered"]) == ("Student A", 2)
    assert detail["totals"] == {"participants": 4, "answered": 5, "finished": 0, "removed": 0, "flagged": 1,
                                "fullscreenExits": 4, "copyPasteAttempts": 1, "averageScore": 6.0}
    assert admin.exam_paper(world.room)["frozenAnswers"] == {}
