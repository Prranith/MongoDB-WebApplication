"""One paste or one fullscreen exit counts once, even if it is reported twice."""

import uuid
from unittest.mock import patch

from services.exam.room_service import RoomService
from services.proctoring.proctoring_service import ProctoringService


def _student():
    mentor = f"m-{uuid.uuid4().hex[:6]}"
    room_id = RoomService.create_room("Rules", mentor, False, 60, True, True, 5, 3)["roomId"]
    student_id = RoomService.join_room(room_id, "Stu", "ROLL123", "IT")["studentId"]
    return room_id, student_id


def test_repeated_paste_reports_within_the_window_count_once():
    room_id, sid = _student()
    with patch("time.time", return_value=1000.0):
        first = ProctoringService.record_violation(room_id, sid, "copy_paste_attempt")
    for t in (1000.2, 1000.5, 1001.0, 1001.4):          # key repeat / double events
        with patch("time.time", return_value=t):
            again = ProctoringService.record_violation(room_id, sid, "copy_paste_attempt")
    assert first["copyPasteAttempts"] == 1 and again["copyPasteAttempts"] == 1 and not again["blocked"]
    with patch("time.time", return_value=1003.0):        # a separate paste later
        later = ProctoringService.record_violation(room_id, sid, "copy_paste_attempt")
    assert later["copyPasteAttempts"] == 2


def test_limit_still_blocks_after_distinct_attempts():
    room_id, sid = _student()
    results = []
    for t in (2000.0, 2005.0, 2010.0):
        with patch("time.time", return_value=t):
            results.append(ProctoringService.record_violation(room_id, sid, "copy_paste_attempt"))
    assert [r["copyPasteAttempts"] for r in results] == [1, 2, 3]
    assert results[-1]["blocked"] and not results[1]["blocked"]


def test_paste_and_fullscreen_are_deduplicated_separately():
    room_id, sid = _student()
    with patch("time.time", return_value=3000.0):
        ProctoringService.record_violation(room_id, sid, "copy_paste_attempt")
    with patch("time.time", return_value=3000.3):
        res = ProctoringService.record_violation(room_id, sid, "fullscreen_exit")
    assert res["copyPasteAttempts"] == 1 and res["fullscreenExits"] == 1


def test_simultaneous_reports_of_one_paste_count_once():
    """Racing requests all read the old timestamp; only the atomic claim stops them."""
    from concurrent.futures import ThreadPoolExecutor

    import time as _time
    from services.proctoring import proctoring_service as ps

    real_one = ps.redis_one

    def slow_one(command):            # database latency, so the requests really overlap
        value = real_one(command)
        if command[0] == "HGET" and str(command[2]).startswith("participant:"):
            _time.sleep(0.05)
        return value

    room_id, sid = _student()
    with patch("time.time", return_value=4000.0), patch.object(ps, "redis_one", slow_one):
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(lambda _: ProctoringService.record_violation(room_id, sid, "copy_paste_attempt"), range(5)))
    with patch("time.time", return_value=4000.0):
        final = ProctoringService.record_violation(room_id, sid, "copy_paste_attempt")
    assert final["copyPasteAttempts"] == 1 and not any(r["blocked"] for r in results)


def test_reports_straddling_a_time_slot_count_once():
    room_id, sid = _student()
    with patch("time.time", return_value=5000.0 * 1.5 - 0.1):   # end of one slot
        ProctoringService.record_violation(room_id, sid, "copy_paste_attempt")
    with patch("time.time", return_value=5000.0 * 1.5 + 0.1):   # start of the next
        res = ProctoringService.record_violation(room_id, sid, "copy_paste_attempt")
    assert res["copyPasteAttempts"] == 1
