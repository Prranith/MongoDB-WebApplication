"""The notification service's single access point to the optional exam service.

:class:`ExamGateway` wraps the lazily resolved ``ExamDirectory`` (a Gateway /
Facade). It owns both availability rules, so callers never reach through each
other to look the exam service up:

* :meth:`require` for building emails: a missing service skips the email.
* :meth:`authorize_mentor` for mentor requests: a missing service is a 503,
  then 404 for an unknown exam and 403 for anyone but its mentor.
"""

from __future__ import annotations

from collections.abc import Callable

from codeleaf.common.errors import Forbidden, NotFound, ServiceUnavailable
from codeleaf.contracts import room_ids
from codeleaf.contracts.exam import ExamDirectory, ExamSummary
from codeleaf.services.notification.application.errors import NotificationSkipped


class ExamGateway:
    def __init__(self, getter: Callable[[], ExamDirectory | None]) -> None:
        self._getter = getter

    def require(self) -> ExamDirectory:
        """The exam service, or :class:`NotificationSkipped` when it is not enabled."""
        exams = self._getter()
        if exams is None:
            raise NotificationSkipped("exam service unavailable")
        return exams

    def authorize_mentor(self, raw_room_id: str, user_id: str) -> ExamSummary:
        """The exam's summary if ``user_id`` is its mentor."""
        exams = self._getter()
        if exams is None:
            raise ServiceUnavailable("Exams are not available right now")
        room_id = room_ids.normalize(raw_room_id)
        summary = exams.summary(room_id)
        if summary is None:
            raise NotFound("Exam not found")
        if not exams.is_mentor(room_id, user_id):
            raise Forbidden("Only the exam's mentor can do this")
        return summary
