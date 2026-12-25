from __future__ import annotations

import pytest

from codeleaf.contracts.events import ExamScheduled
from codeleaf.contracts.notification import DeliveryFailed, Mailer
from codeleaf.services.notification.tests.support import MENTOR, ROOM, START, make_harness, outbox


def test_status_requires_mentor_and_known_exam() -> None:
    h, _ = make_harness()
    assert h.client.get(f"/api/v1/notifications/exams/{ROOM}").status_code == 401
    assert h.login_as("student").get(f"/api/v1/notifications/exams/{ROOM}").status_code == 403
    assert h.login_as(MENTOR).get("/api/v1/notifications/exams/99999999999").status_code == 404


def test_status_reports_each_kind() -> None:
    h, _ = make_harness()
    h.events.publish(ExamScheduled(room_id=ROOM, mentor_id=MENTOR, scheduled_start_at=START))

    body = h.login_as(MENTOR).get("/api/v1/notifications/exams/123-4567-8901").json()

    assert body["roomId"] == ROOM
    assert body["scheduled"]["state"] == "sent" and body["scheduled"]["error"] is None
    assert body["started"] is None and body["results"] is None


def test_resend_details_forces_a_new_email_in_the_requested_zone() -> None:
    h, _ = make_harness()
    mentor = h.login_as(MENTOR)
    h.events.publish(ExamScheduled(room_id=ROOM, mentor_id=MENTOR, scheduled_start_at=START))

    response = mentor.post(f"/api/v1/notifications/exams/{ROOM}/details",
                           json={"tzOffsetMinutes": -300, "tzLabel": "EST"})

    assert response.status_code == 200
    assert response.json()["kind"] == "scheduled"
    assert response.json()["to"] == "ad•••@example.com"
    assert len(outbox(h)) == 2
    assert "11:00 PM EST (UTC-05:00)" in outbox(h)[-1].subject


def test_resend_details_maps_transport_failure_to_502(monkeypatch: pytest.MonkeyPatch) -> None:
    h, _ = make_harness()

    def fail(message):
        raise DeliveryFailed("smtp down")

    monkeypatch.setattr(h.container.resolve(Mailer).transport, "send", fail)
    response = h.login_as(MENTOR).post(f"/api/v1/notifications/exams/{ROOM}/details", json={})

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "UPSTREAM_FAILED"
    assert "smtp" not in response.json()["error"]["message"].lower()


def test_resend_details_is_forbidden_for_others_and_validates_offset() -> None:
    h, _ = make_harness()
    assert h.login_as("student").post(f"/api/v1/notifications/exams/{ROOM}/details", json={}).status_code == 403
    bad = h.login_as(MENTOR).post(f"/api/v1/notifications/exams/{ROOM}/details", json={"tzOffsetMinutes": 5000})
    assert bad.status_code == 422


def test_resend_is_rate_limited() -> None:
    h, _ = make_harness(settings={"rate_limits_enabled": True})
    mentor = h.login_as(MENTOR)
    statuses = [mentor.post(f"/api/v1/notifications/exams/{ROOM}/details", json={}).status_code for _ in range(4)]
    assert statuses == [200, 200, 200, 429]
