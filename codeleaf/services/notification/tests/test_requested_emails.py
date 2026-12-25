"""``ExamEmailRequested``: the mentor's manual "email the details / resend the results" action."""

from __future__ import annotations

from datetime import timedelta

import pytest

from codeleaf.contracts.events import ExamEmailRequested, ExamEnded
from codeleaf.contracts.exam import ExamSummary
from codeleaf.contracts.notification import DeliveryFailed, Mailer
from codeleaf.services.notification.tests.support import MENTOR, ROOM, START, make_harness, outbox


def _request(kind: str = "details", request_id: str = "r1", **extra) -> ExamEmailRequested:
    return ExamEmailRequested(room_id=ROOM, mentor_id=MENTOR, kind=kind, request_id=request_id, **extra)


def _with_status(exams, status: str) -> None:
    summary = exams.summaries[ROOM]
    exams.summaries[ROOM] = ExamSummary(**{**summary.__dict__, "status": status, "started_at": START,
                                           "ended_at": START + timedelta(minutes=90)})


def test_details_request_sends_the_details_email_in_the_requested_zone_each_time() -> None:
    h, _ = make_harness()

    h.events.publish(_request(tz_offset_minutes=-300, tz_label="EST"))
    h.events.publish(_request(request_id="r2"))

    assert len(outbox(h)) == 2   # forced: a repeat request is mailed again
    assert outbox(h)[0].to == ("ada@example.com",)
    assert "11:00 PM EST (UTC-05:00)" in outbox(h)[0].subject
    status = h.login_as(MENTOR).get(f"/api/v1/notifications/exams/{ROOM}").json()
    assert status["scheduled"]["state"] == "sent"


def test_results_request_resends_the_results_after_they_were_sent() -> None:
    h, exams = make_harness()
    _with_status(exams, "ended")
    h.events.publish(ExamEnded(room_id=ROOM, mentor_id=MENTOR, ended_at=START, reason="manual"))

    h.events.publish(_request("results"))

    assert [m.subject.split(":")[0] for m in outbox(h)] == ["Results", "Results"]
    assert {a.filename for a in outbox(h)[-1].attachments} == {"results_all.csv", "results_clean.csv"}


def test_results_request_for_an_unfinished_exam_sends_nothing() -> None:
    h, _ = make_harness()
    h.events.publish(_request("results"))
    assert outbox(h) == []


def test_a_request_naming_another_mentor_is_ignored() -> None:
    h, _ = make_harness()
    h.events.publish(ExamEmailRequested(room_id=ROOM, mentor_id="intruder", kind="details", request_id="x"))
    h.events.publish(ExamEmailRequested(room_id="99999999999", mentor_id=MENTOR, kind="details", request_id="y"))
    assert outbox(h) == []


def test_a_failed_requested_send_is_recorded_not_raised(monkeypatch: pytest.MonkeyPatch) -> None:
    h, exams = make_harness()
    _with_status(exams, "live")

    def fail(message):
        raise DeliveryFailed("smtp down")

    monkeypatch.setattr(h.container.resolve(Mailer).transport, "send", fail)
    h.events.publish(_request())   # must not raise to the publisher

    status = h.login_as(MENTOR).get(f"/api/v1/notifications/exams/{ROOM}").json()
    assert status["started"]["state"] == "failed" and status["started"]["error"] == "smtp down"
