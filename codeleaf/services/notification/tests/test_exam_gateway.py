"""ExamGateway: the one owner of exam-service availability and mentor authorization."""

from __future__ import annotations

import pytest

from codeleaf.common.errors import Forbidden, NotFound, ServiceUnavailable
from codeleaf.services.notification.application.errors import NotificationSkipped
from codeleaf.services.notification.application.exam_gateway import ExamGateway
from codeleaf.services.notification.tests.support import MENTOR, ROOM, FakeExams


def test_require_skips_the_email_when_exams_are_disabled() -> None:
    with pytest.raises(NotificationSkipped):
        ExamGateway(lambda: None).require()


def test_require_returns_the_directory() -> None:
    exams = FakeExams()
    assert ExamGateway(lambda: exams).require() is exams


def test_authorize_mentor_checks_availability_existence_then_ownership() -> None:
    exams = FakeExams()
    gateway = ExamGateway(lambda: exams)

    assert gateway.authorize_mentor("123 4567 8901", MENTOR).room_id == ROOM
    with pytest.raises(ServiceUnavailable):
        ExamGateway(lambda: None).authorize_mentor(ROOM, MENTOR)
    with pytest.raises(NotFound):
        gateway.authorize_mentor("99999999999", MENTOR)
    with pytest.raises(Forbidden):
        gateway.authorize_mentor(ROOM, "someone-else")
