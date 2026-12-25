"""best_effort: one failing telemetry source degrades only its own section, and is logged."""

from __future__ import annotations

import pytest

from codeleaf.common.clock import FrozenClock
from codeleaf.services.admin.application import best_effort as module
from codeleaf.services.admin.application.best_effort import best_effort
from codeleaf.services.admin.application.collaborators import Collaborator, Collaborators
from codeleaf.services.admin.application.users import UserAdministration
from codeleaf.services.admin.tests.fakes import FakeIdentityAdmin


class _Log:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    def warning(self, event: str, **fields) -> None:
        self.events.append((event, fields))


class _BrokenRequests:
    def subject_stats(self, subjects, *, since):
        raise RuntimeError("telemetry down")

    def subject_activity(self, subject, *, limit):
        raise RuntimeError("telemetry down")


@pytest.fixture
def log(monkeypatch) -> _Log:
    recorder = _Log()
    monkeypatch.setattr(module, "log", recorder)
    return recorder


def test_returns_the_value_when_the_call_succeeds(log: _Log) -> None:
    assert best_effort(lambda: 7, 0, section="x") == 7
    assert log.events == []


def test_returns_the_default_and_logs_the_section_when_the_call_fails(log: _Log) -> None:
    def boom() -> int:
        raise ValueError("nope")

    assert best_effort(boom, 0, section="requests") == 0
    assert log.events == [("admin_section_failed", {"section": "requests", "exc_info": True})]


def test_failing_request_history_still_lists_users_with_zero_traffic(log: _Log) -> None:
    identity = FakeIdentityAdmin()
    missing = Collaborator("exam", lambda: None)
    collaborators = Collaborators(identity=Collaborator("identity", lambda: identity), exams=missing,
                                  meetings=missing, jobs=missing, media=missing)
    users = UserAdministration(collaborators, _BrokenRequests(), auditor=None, clock=FrozenClock())

    rows = users.list()

    assert [row.user.id for row in rows.items] == ["u1", "u2", "u3"]
    assert all(row.requests_7d == 0 and row.failures_7d == 0 for row in rows.items)
    assert ("admin_section_failed", {"section": "user_traffic", "exc_info": True}) in log.events
