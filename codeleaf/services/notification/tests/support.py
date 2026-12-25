"""Fakes of the contracts notification reads, and harness helpers."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from codeleaf.app.testing import Harness
from codeleaf.contracts.exam import ExamDirectory, ExamResults, ExamSummary, ProctoringPolicy, ResultRow
from codeleaf.contracts.identity import UserDirectory, UserSummary
from codeleaf.contracts.notification import Mailer

ROOM = "12345678901"
MENTOR = "mentor-1"
START = datetime(2026, 3, 2, 4, 0, tzinfo=UTC)


class FakeExams:
    def __init__(self) -> None:
        self.summaries: dict[str, ExamSummary] = {ROOM: ExamSummary(
            room_id=ROOM, title="Data Structures Midterm", mentor_id=MENTOR, status="waiting", timed=True,
            duration_minutes=90, scheduled_start_at=START, question_count=3, total_marks=40,
            question_types=("mcq", "mcq", "coding"), languages=("python", "c"))}
        self.policy = ProctoringPolicy(fullscreen_required=True, block_copy_paste=True, max_fullscreen_exits=3,
                                       max_copy_paste_attempts=2)
        self.rows: list[ResultRow] = [
            ResultRow(rank=1, student_id="s1", name="Grace Hopper", roll_no="R1", branch="CSE", section="A",
                      score=95, answered=12, correct=11, finished=True),
            ResultRow(rank=2, student_id="s3", name="Alan Turing", roll_no="R3", branch="CSE", section="A",
                      score=60, answered=10, correct=7, finished=True, fullscreen_exits=1, copy_paste_attempts=1),
            ResultRow(rank=3, student_id="s2", name="=HYPERLINK(\"http://evil\")", roll_no="+R2", branch="ECE",
                      section="B", score=40.5, answered=6, correct=4, finished=False,
                      removed_reason="Left fullscreen too often", fullscreen_exits=3),
        ]

    def summary(self, room_id: str) -> ExamSummary | None:
        return self.summaries.get(room_id)

    def proctoring_policy(self, room_id: str) -> ProctoringPolicy | None:
        return self.policy if room_id in self.summaries else None

    def participant(self, room_id, student_id):
        return None

    def is_mentor(self, room_id: str, user_id: str) -> bool:
        summary = self.summaries.get(room_id)
        return bool(summary and summary.mentor_id == user_id)

    def is_participant_account(self, room_id, user_id) -> bool:
        return False

    def results(self, room_id: str) -> ExamResults | None:
        summary = self.summaries.get(room_id)
        if summary is None:
            return None
        ended = ExamSummary(**{**summary.__dict__, "status": "ended", "started_at": START,
                               "ended_at": START + timedelta(minutes=90)})
        return ExamResults(summary=ended, max_score=100, question_count=12, rows=self.rows)


class FakeUsers:
    def __init__(self) -> None:
        self.users = {MENTOR: UserSummary(id=MENTOR, name="Ada Lovelace", email="ada@example.com")}

    def get(self, user_id: str) -> UserSummary | None:
        return self.users.get(user_id)

    def get_many(self, user_ids):
        return {u: self.users[u] for u in user_ids if u in self.users}


def make_harness(**kwargs) -> tuple[Harness, FakeExams]:
    exams = FakeExams()
    harness = Harness(services=["notification"], fakes={ExamDirectory: exams, UserDirectory: FakeUsers()},
                      **kwargs)
    return harness, exams


def outbox(h: Harness):
    return h.container.resolve(Mailer).transport.outbox
