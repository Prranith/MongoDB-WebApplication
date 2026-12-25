from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace

import pytest

from codeleaf.app.testing import Harness
from codeleaf.contracts.events import ExamPurged, ParticipantReinstated, ViolationLimitReached
from codeleaf.contracts.exam import ExamDirectory, ExamSummary, ParticipantRef, ProctoringPolicy
from codeleaf.contracts.proctoring import ProctoringLedger, ViolationCounts

ROOM = "12345678901"
MENTOR = "mentor-1"


class FakeExamDirectory:
    def __init__(self) -> None:
        self.status = "live"
        self.policy = ProctoringPolicy(fullscreen_required=True, block_copy_paste=True,
                                       max_fullscreen_exits=5, max_copy_paste_attempts=3)
        self.participants: dict[str, ParticipantRef] = {}

    def add(self, student_id: str, account_id: str) -> None:
        self.participants[student_id] = ParticipantRef(student_id=student_id, account_id=account_id,
                                                       name=student_id, roll_no="R1")

    def summary(self, room_id: str) -> ExamSummary | None:
        if room_id != ROOM:
            return None
        return ExamSummary(room_id=ROOM, title="Exam", mentor_id=MENTOR, status=self.status, timed=False,
                           duration_minutes=60)

    def proctoring_policy(self, room_id: str) -> ProctoringPolicy | None:
        return self.policy if room_id == ROOM else None

    def participant(self, room_id: str, student_id: str) -> ParticipantRef | None:
        return self.participants.get(student_id) if room_id == ROOM else None

    def is_mentor(self, room_id: str, user_id: str) -> bool:
        return room_id == ROOM and user_id == MENTOR

    def is_participant_account(self, room_id: str, user_id: str) -> bool:
        return any(p.account_id == user_id for p in self.participants.values())

    def results(self, room_id: str):
        return None


@pytest.fixture
def exams() -> FakeExamDirectory:
    directory = FakeExamDirectory()
    directory.add("s1", "acct-1")
    directory.add("s2", "acct-2")
    return directory


@pytest.fixture
def harness(exams: FakeExamDirectory) -> Harness:
    return Harness(services=["proctoring"], fakes={ExamDirectory: exams})


def report(harness: Harness, kind: str, *, student: str = "s1", account: str = "acct-1", room: str = ROOM):
    client = harness.login_as(account)
    return client.post(f"/api/v1/proctoring/exams/{room}/participants/{student}/violations", json={"type": kind})


def test_a_report_is_counted_and_returns_counts_and_limits(harness: Harness) -> None:
    response = report(harness, "copy_paste")

    assert response.status_code == 200
    body = response.json()
    assert body["counted"] is True and body["copyPasteAttempts"] == 1 and body["fullscreenExits"] == 0
    assert body["limits"] == {"fullscreenExits": 5, "copyPasteAttempts": 3}
    assert body["blocked"] is False and body["blockedReason"] == ""
    assert body["lastFlaggedAt"].endswith("Z")


def test_counts_carry_the_time_of_the_newest_violation_of_each_kind(harness: Harness) -> None:
    report(harness, "copy_paste")
    [counts] = harness.container.resolve(ProctoringLedger).counts(ROOM, ["s1"]).values()
    assert counts.last_copy_paste_at is not None and counts.last_copy_paste_at == counts.last_flagged_at
    assert counts.last_fullscreen_exit_at is None  # never happened


def test_repeated_reports_within_the_window_count_once(harness: Harness) -> None:
    report(harness, "copy_paste")
    for step in (0.2, 0.3, 0.5, 0.4):  # key repeat / double events, all < 1.5 s after the counted one
        harness.clock.advance(step)
        again = report(harness, "copy_paste").json()
        assert again["counted"] is False
    assert again["copyPasteAttempts"] == 1
    harness.clock.advance(1.6)
    assert report(harness, "copy_paste").json()["copyPasteAttempts"] == 2


def test_paste_and_fullscreen_are_deduplicated_separately(harness: Harness) -> None:
    report(harness, "copy_paste")
    harness.clock.advance(0.3)
    body = report(harness, "fullscreen_exit").json()
    assert body["copyPasteAttempts"] == 1 and body["fullscreenExits"] == 1


def test_simultaneous_reports_of_one_gesture_count_once(harness: Harness) -> None:
    with ThreadPoolExecutor(max_workers=5) as pool:
        results = list(pool.map(lambda _: report(harness, "copy_paste").json(), range(5)))
    assert sum(r["counted"] for r in results) == 1
    assert report(harness, "copy_paste").json()["copyPasteAttempts"] == 1


def test_reaching_the_limit_blocks_and_publishes_exactly_once(harness: Harness) -> None:
    bodies = []
    for attempt in range(3):
        if attempt:
            harness.clock.advance(5)
        bodies.append(report(harness, "copy_paste").json())
    assert [b["copyPasteAttempts"] for b in bodies] == [1, 2, 3]
    assert bodies[-1]["blocked"] and bodies[-1]["blockedReason"] == "Copy/paste attempt limit reached (3)."
    assert not bodies[1]["blocked"]

    # Duplicates at the limit (the old operator-precedence bug re-kicked here).
    harness.clock.advance(0.2)
    duplicate = report(harness, "copy_paste").json()
    assert duplicate["blocked"] and duplicate["counted"] is False

    events = harness.events.of_type(ViolationLimitReached)
    assert len(events) == 1
    assert (events[0].room_id, events[0].student_id, events[0].violation_type) == (ROOM, "s1", "copy_paste")


def test_reports_are_counted_whatever_the_room_settings(harness: Harness, exams: FakeExamDirectory) -> None:
    # The original product counted (and limited) every report; the browser only reports enforced kinds.
    exams.policy = replace(exams.policy, fullscreen_required=False, block_copy_paste=False,
                           max_copy_paste_attempts=1)
    body = report(harness, "copy_paste").json()
    assert body["counted"] is True and body["copyPasteAttempts"] == 1 and body["blocked"] is True


def test_only_the_reported_kind_can_block(harness: Harness, exams: FakeExamDirectory) -> None:
    exams.policy = replace(exams.policy, max_copy_paste_attempts=1)
    assert report(harness, "copy_paste").json()["blocked"] is True
    body = report(harness, "fullscreen_exit").json()
    assert body["fullscreenExits"] == 1 and body["blocked"] is False


@pytest.mark.parametrize("change, status, code", [
    ({"kicked": True}, 403, "PARTICIPANT_REMOVED"),
    ({"finished": True}, 403, "PARTICIPANT_FINISHED"),
])
def test_removed_or_finished_participants_are_rejected(harness: Harness, exams: FakeExamDirectory,
                                                       change: dict, status: int, code: str) -> None:
    exams.participants["s1"] = replace(exams.participants["s1"], **change)
    response = report(harness, "copy_paste")
    assert response.status_code == status and response.json()["error"]["code"] == code


def test_only_the_participants_own_account_can_report(harness: Harness) -> None:
    response = report(harness, "copy_paste", student="s1", account="acct-2")
    assert response.status_code == 403


def test_reports_need_a_live_exam(harness: Harness, exams: FakeExamDirectory) -> None:
    exams.status = "waiting"
    response = report(harness, "copy_paste")
    assert response.status_code == 409 and response.json()["error"]["code"] == "EXAM_NOT_LIVE"


def test_unknown_rooms_students_and_types_are_rejected(harness: Harness) -> None:
    assert report(harness, "copy_paste", room="10987654321").status_code == 404
    assert report(harness, "copy_paste", student="ghost").status_code == 404
    assert report(harness, "screenshot").status_code == 422
    assert harness.anonymous().post(f"/api/v1/proctoring/exams/{ROOM}/participants/s1/violations",
                                    json={"type": "copy_paste"}).status_code == 401


def test_room_ids_in_paths_are_normalised(harness: Harness) -> None:
    assert report(harness, "copy_paste", room="123 4567 8901").status_code == 200


def test_mentor_sees_counts_and_others_do_not(harness: Harness) -> None:
    report(harness, "copy_paste")
    report(harness, "fullscreen_exit", student="s2", account="acct-2")

    listing = harness.login_as(MENTOR).get(f"/api/v1/proctoring/exams/{ROOM}/participants")
    assert listing.status_code == 200
    items = listing.json()["items"]
    assert [(i["studentId"], i["copyPasteAttempts"], i["fullscreenExits"]) for i in items] == \
        [("s1", 1, 0), ("s2", 0, 1)]
    assert harness.login_as("acct-1").get(f"/api/v1/proctoring/exams/{ROOM}/participants").status_code == 403


def test_mentor_listing_pages_with_a_cursor(harness: Harness) -> None:
    report(harness, "copy_paste")
    report(harness, "copy_paste", student="s2", account="acct-2")
    mentor = harness.login_as(MENTOR)

    first = mentor.get(f"/api/v1/proctoring/exams/{ROOM}/participants", params={"limit": 1}).json()
    assert [i["studentId"] for i in first["items"]] == ["s1"] and first["nextCursor"]
    second = mentor.get(f"/api/v1/proctoring/exams/{ROOM}/participants",
                        params={"limit": 1, "cursor": first["nextCursor"]}).json()
    assert [i["studentId"] for i in second["items"]] == ["s2"] and second["nextCursor"] is None


def test_ledger_contract_is_read_only_counts(harness: Harness) -> None:
    report(harness, "copy_paste")
    ledger = harness.container.resolve(ProctoringLedger)

    counts = ledger.counts(ROOM, ["s1", "s2"])
    assert counts["s1"].copy_paste_attempts == 1 and counts["s2"] == ViolationCounts()

    assert not hasattr(ledger, "reset")   # counts are cleared only by observing ParticipantReinstated


def test_reinstated_participants_keep_their_counts_and_the_next_violation_blocks_again(harness: Harness) -> None:
    for _ in range(3):
        report(harness, "copy_paste")
        harness.clock.advance(5)
    harness.events.publish(ParticipantReinstated(room_id=ROOM, student_id="s1"))

    body = report(harness, "copy_paste").json()
    assert body["copyPasteAttempts"] == 4 and body["blocked"]
    assert len(harness.events.of_type(ViolationLimitReached)) == 2


def test_purging_an_exam_deletes_its_ledgers(harness: Harness) -> None:
    report(harness, "copy_paste")
    harness.events.publish(ExamPurged(room_id=ROOM))
    assert harness.container.resolve(ProctoringLedger).counts(ROOM, ["s1"])["s1"] == ViolationCounts()


def test_reports_are_rate_limited(exams: FakeExamDirectory) -> None:
    harness = Harness(services=["proctoring"], fakes={ExamDirectory: exams},
                      settings={"rate_limits_enabled": True})
    statuses = [report(harness, "copy_paste").status_code for _ in range(31)]
    assert statuses.count(200) == 30 and statuses[-1] == 429


def test_service_refuses_to_start_without_an_exam_directory() -> None:
    from codeleaf.common.kernel import ModuleGraphError

    with pytest.raises(ModuleGraphError, match="proctoring requires ExamDirectory"):
        Harness(services=["proctoring"])
