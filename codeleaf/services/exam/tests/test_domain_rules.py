"""Small rules that now live in one place: permitted statuses, search, languages, schedules, cursors."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from codeleaf.common.errors import ValidationFailed
from codeleaf.common.pagination import encode_cursor
from codeleaf.contracts.assessment import QuestionType
from codeleaf.contracts.execution import Language
from codeleaf.services.exam.application.authoring import ScheduleRequest
from codeleaf.services.exam.application.paging import decode_position
from codeleaf.services.exam.domain.lifecycle import ExamStatus, Lifecycle, Operation
from codeleaf.services.exam.domain.paper import CodingPart, Question
from codeleaf.services.exam.domain.participant import Participant
from codeleaf.services.exam.domain.schedule import SchedulePolicy
from codeleaf.services.exam.domain.submission import SubmittedAnswer

NOW = datetime(2026, 6, 1, 9, 0, tzinfo=UTC)
W, L, E = ExamStatus.WAITING, ExamStatus.LIVE, ExamStatus.ENDED


@pytest.mark.parametrize(("operation", "statuses"), [
    (Operation.LOCK, (W, L)), (Operation.EDIT_PAPER, (W, L)), (Operation.SCHEDULE, (W,)),
    (Operation.SUBMIT, (L,)), (Operation.DISCARD, (W,)),
])
def test_permitted_statuses_come_from_the_table_in_declaration_order(operation: Operation,
                                                                    statuses: tuple[ExamStatus, ...]) -> None:
    assert Lifecycle.permitted(operation) == statuses


def test_every_operation_has_permitted_statuses_consistent_with_allows() -> None:
    for operation in Operation:
        assert Lifecycle.permitted(operation) == tuple(s for s in ExamStatus if Lifecycle.allows(s, operation))
    assert E not in Lifecycle.permitted(Operation.LOCK)


def test_participant_search_matches_name_or_roll_number() -> None:
    person = Participant("r", "aaaaaaaaaaaa", "acct", "Ada Lovelace", "21CS042", "cse", "a", NOW)
    assert person.matches("lovelace") and person.matches("cs04") and person.matches("")
    assert not person.matches("turing")
    assert not person.matches("ADA")          # the caller lower-cases the needle


def test_coding_part_requires_an_allowed_language() -> None:
    part = CodingPart((Language.PYTHON,))
    assert part.require_language(Language.PYTHON) is Language.PYTHON
    with pytest.raises(ValidationFailed, match="java is not allowed for this question"):
        part.require_language(Language.JAVA)


def test_a_coding_answer_without_a_coding_part_is_refused_as_before() -> None:
    question = Question("q2", QuestionType.CODING, 1.0)
    with pytest.raises(ValidationFailed, match="python is not allowed for this question"):
        SubmittedAnswer(code="x", language="python").checked_for(question)


def test_schedule_request_builds_a_normalised_schedule() -> None:
    later = NOW + timedelta(hours=1)
    request = ScheduleRequest(int(later.timestamp()), confirmed=True, tz_offset_minutes=330, tz_label=" IST ")
    schedule = request.to_schedule(NOW)
    assert (schedule.start_at, schedule.confirmed) == (later, True)
    assert schedule.tz_offset_minutes == SchedulePolicy.tz_offset(330)
    assert schedule.tz_label == SchedulePolicy.tz_label(" IST ")
    assert request.to_schedule(NOW, confirmed=False).confirmed is False
    assert ScheduleRequest(None, confirmed=True).to_schedule(NOW) is None


def test_decode_position_reads_a_keyset_cursor() -> None:
    cursor = encode_cursor({"joinedAt": NOW.isoformat(), "sid": "abc"})
    assert decode_position(cursor, "joinedAt", "sid") == (NOW, "abc")
    assert decode_position(None, "joinedAt", "sid") is None


@pytest.mark.parametrize("position", [{"sid": "x"}, {"joinedAt": "bad", "sid": "x"}, {"joinedAt": NOW.isoformat()}])
def test_decode_position_turns_a_broken_cursor_into_a_validation_error(position: dict) -> None:
    with pytest.raises(ValidationFailed, match="Invalid cursor"):
        decode_position(encode_cursor(position), "joinedAt", "sid")
