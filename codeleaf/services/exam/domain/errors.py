"""Exam domain errors. Each maps to one HTTP status through its base class."""

from __future__ import annotations

from datetime import datetime

from codeleaf.common.clock import iso
from codeleaf.common.errors import Conflict, Forbidden, NotFound


class ExamNotFound(NotFound):
    def __init__(self) -> None:
        super().__init__("Exam not found")


class NotExamMentor(Forbidden):
    code = "NOT_EXAM_MENTOR"

    def __init__(self) -> None:
        super().__init__("Only the exam's mentor can do this")


class NotParticipant(Forbidden):
    code = "NOT_A_PARTICIPANT"

    def __init__(self) -> None:
        super().__init__("Join the exam first")


class ParticipantRemoved(Forbidden):
    code = "PARTICIPANT_REMOVED"

    def __init__(self, reason: str, by: str) -> None:
        super().__init__("You have been removed from this exam", details={"reason": reason, "by": by})


class AlreadySubmitted(Conflict):
    code = "ALREADY_SUBMITTED"

    def __init__(self) -> None:
        super().__init__("Thanks for writing the test. Your test is already submitted.")


class IdentityMismatch(Forbidden):
    code = "IDENTITY_MISMATCH"


class ExamLocked(Forbidden):
    code = "EXAM_LOCKED"

    def __init__(self) -> None:
        super().__init__("This exam is closed to new students")


class ExamFull(Conflict):
    code = "EXAM_FULL"

    def __init__(self, capacity: int) -> None:
        super().__init__(f"This exam room is full ({capacity} students)", details={"capacity": capacity})


class ExamScheduledError(Conflict):
    code = "EXAM_SCHEDULED"

    def __init__(self, start_at: datetime) -> None:
        super().__init__("This exam is scheduled to start later. Confirm the schedule, or start now to begin "
                         "immediately.", details={"scheduledStartAt": iso(start_at)})


class ExamAlreadyStartedError(Conflict):
    code = "EXAM_STARTED"

    def __init__(self) -> None:
        super().__init__("The exam has already started")


class ExamNotLiveError(Conflict):
    code = "EXAM_NOT_LIVE"

    def __init__(self) -> None:
        super().__init__("The exam is not live")


class ExamEndedError(Conflict):
    code = "EXAM_ENDED"

    def __init__(self) -> None:
        super().__init__("The exam has ended")


class QuestionNotFound(NotFound):
    code = "QUESTION_NOT_FOUND"

    def __init__(self) -> None:
        super().__init__("Question not found")


class DatasetNotFound(NotFound):
    code = "DATASET_NOT_FOUND"

    def __init__(self) -> None:
        super().__init__("Dataset not found")


class ParticipantNotFound(NotFound):
    code = "PARTICIPANT_NOT_FOUND"

    def __init__(self) -> None:
        super().__init__("Student not found in this exam")


class AnswerKeyMissing(Conflict):
    code = "ANSWER_KEY_MISSING"

    def __init__(self) -> None:
        super().__init__("This question's expected answer has not been prepared yet")
