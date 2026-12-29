from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from codeleaf.app.testing import Harness
from codeleaf.contracts.assessment import Grader
from codeleaf.contracts.execution import CodeExecutor
from codeleaf.contracts.jobs import JobHandlerRegistry, JobQueue
from codeleaf.contracts.media import MediaLibrary, MediaScopes
from codeleaf.contracts.proctoring import ProctoringLedger
from codeleaf.contracts.query_engines import MongoQueryEngine, SqlQueryEngine
from codeleaf.contracts.room_ids import RoomIdRegistry
from codeleaf.services.exam.tests.fakes import (
    FakeExecutor,
    FakeGrader,
    FakeLedger,
    FakeMedia,
    FakeMongoEngine,
    FakeRoomRegistry,
    FakeSqlEngine,
    InlineJobs,
)

MCQ = {"id": "q1", "type": "mcq", "text": "Pick", "marks": 2,
       "mcq": {"options": ["a", "b", "c"], "correctOptions": [1]}}
CODING = {"id": "q2", "type": "coding", "text": "Echo", "marks": 9,
          "coding": {"allowedLanguages": ["python"], "templateType": "scratch",
                     "templates": {"python": {"starterCode": "# start", "driverCode": "# driver",
                                              "editorialCode": "SECRET-EDITORIAL"}},
                     "testCases": [{"input": "1", "expectedOutput": "out:1", "isSample": True},
                                   {"input": "SECRET-IN-1", "expectedOutput": "hidden-expected-a"},
                                   {"input": "SECRET-IN-2", "expectedOutput": "hidden-expected-b"}]}}
#: A small graded question. (A multiple-choice answer is only graded when the exam is handed in or ends.)
ECHO = {**CODING, "id": "q1", "marks": 2}
RIGHT = {"code": "pass", "language": "python"}
WRONG = {"code": "fail", "language": "python"}


class ExamWorld:
    """A harness with every exam collaborator faked, plus shortcuts for common steps."""

    def __init__(self, *, env: dict[str, str] | None = None, settings: dict[str, Any] | None = None,
                 optional: bool = True) -> None:
        self.registry = FakeRoomRegistry()
        self.grader = FakeGrader()
        self.jobs = InlineJobs()
        self.mongo = FakeMongoEngine()
        self.sql = FakeSqlEngine()
        self.executor = FakeExecutor()
        self.ledger = FakeLedger()
        self.media = FakeMedia()
        fakes: dict[type, Any] = {RoomIdRegistry: self.registry, Grader: self.grader, JobQueue: self.jobs,
                                  JobHandlerRegistry: self.jobs}
        if optional:
            fakes.update({MongoQueryEngine: self.mongo, SqlQueryEngine: self.sql, CodeExecutor: self.executor,
                          ProctoringLedger: self.ledger, MediaScopes: self.media, MediaLibrary: self.media})
        self.harness = Harness(services=["exam"], env=env, settings=settings, fakes=fakes)
        self.clock = self.harness.clock
        self.events = self.harness.events
        self.mentor = self.harness.login_as("mentor-1", "Mentor")
        self.room = ""
        self._students = 0

    def client(self, user_id: str) -> TestClient:
        return self.harness.login_as(user_id)

    # Shortcuts ---------------------------------------------------------------
    def create(self, **body: Any) -> dict:
        response = self.mentor.post("/api/v1/exams", json={"title": "Finals", **body})
        assert response.status_code == 201, response.text
        self.room = response.json()["roomId"]
        return response.json()

    def url(self, path: str = "") -> str:
        return f"/api/v1/exams/{self.room}{path}"

    def paper(self, *questions: dict) -> dict:
        response = self.mentor.put(self.url("/questions"), json={"questions": list(questions)})
        assert response.status_code == 200, response.text
        return response.json()

    def start(self, **body: Any) -> dict:
        response = self.mentor.post(self.url("/start"), json=body or None)
        assert response.status_code == 200, response.text
        return response.json()

    def join(self, user_id: str | None = None, *, name: str = "", roll: str = "") -> tuple[TestClient, str]:
        self._students += 1
        user_id = user_id or f"student-{self._students}"
        client = self.client(user_id)
        response = client.post(self.url("/participants"), json={
            "name": name or f"Student {chr(64 + self._students)}", "rollNo": roll or f"21A{self._students}",
            "branch": "cse"})
        assert response.status_code in (200, 201), response.text
        return client, response.json()["participant"]["studentId"]

    def live_exam(self, *questions: dict, **settings: Any) -> None:
        self.create(settings=settings or None)
        self.paper(*(questions or (MCQ, CODING)))
        self.start()


@pytest.fixture
def world() -> ExamWorld:
    return ExamWorld()
