"""Contract fakes for exam tests (behave like the real providers, deterministically)."""

from __future__ import annotations

import random
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from codeleaf.common.errors import AppError, Conflict, NotFound
from codeleaf.common.ids import new_id
from codeleaf.contracts.assessment import (
    Answer,
    CaseOutcome,
    CodingKey,
    GradableQuestion,
    GradeResult,
    GradingOptions,
    QuestionType,
    RevealedCase,
    Verdict,
)
from codeleaf.contracts.execution import CaseResult, CaseStatus, Language
from codeleaf.contracts.jobs import JobContext, JobError, JobRejected, JobSpec, JobState, JobView
from codeleaf.contracts.media import MediaAccessPolicy, MediaRef
from codeleaf.contracts.proctoring import ViolationCounts
from codeleaf.contracts.query_engines import MongoQueryResult, QueryFailed, SqlQueryResult
from codeleaf.contracts.room_ids import Reservation, RoomDirectory, RoomKind


class FakeRoomRegistry:
    def __init__(self) -> None:
        self.directories: dict[RoomKind, RoomDirectory] = {}
        self.tokens: dict[str, str] = {}
        self.queue: list[str] = []   # numbers allocate() hands out first (to force collisions)

    def register_directory(self, kind: RoomKind, directory: RoomDirectory) -> None:
        self.directories[kind] = directory

    def reserve(self, kind: RoomKind) -> Reservation:
        room_id = self.allocate(kind)
        token = new_id()
        self.tokens[room_id] = token
        return Reservation(room_id, room_id, token, kind, datetime.now(UTC))

    def redeem(self, kind: RoomKind, room_id: str, token: str) -> None:
        if self.tokens.pop(room_id, None) != token:
            raise Conflict("This room number reservation is no longer valid")

    def allocate(self, kind: RoomKind) -> str:
        if self.queue:
            return self.queue.pop(0)
        return str(random.randint(10**10, 10**11 - 1))

    def kind_of(self, room_id: str) -> RoomKind | None:
        directory = self.directories.get(RoomKind.EXAM)
        return RoomKind.EXAM if directory and directory.room_exists(room_id) else None


class FakeGrader:
    """MCQ: exact set match (partial credit supported). Coding: the "program" is
    the text of the code: ``pass`` passes every case, ``fail`` fails every case,
    ``samples`` passes only samples. Query: ``RIGHT`` is correct."""

    def __init__(self) -> None:
        self.graded: list[tuple[GradableQuestion, Answer, GradingOptions, Any]] = []

    def grade(self, question: GradableQuestion, answer: Answer, *, datasets=None,
              options: GradingOptions | None = None) -> GradeResult:
        options = options or GradingOptions()
        self.graded.append((question, answer, options, datasets))
        if question.type is QuestionType.MCQ:
            chosen, correct = set(answer.selected_options), set(question.mcq.correct_options)
            if chosen == correct:
                return GradeResult(question.marks, question.marks, Verdict.ACCEPTED)
            if question.mcq.partial_credit and chosen and chosen <= correct:
                return GradeResult(round(question.marks * len(chosen) / len(correct), 4), question.marks,
                                   Verdict.PARTIAL)
            return GradeResult(0.0, question.marks, Verdict.WRONG_ANSWER)
        if question.type is QuestionType.CODING:
            return self._coding(question, answer, options)
        if question.query is None:
            raise AssertionError("query questions need a key")
        right = answer.query.strip() == "RIGHT"
        return GradeResult(question.marks if right else 0.0, question.marks,
                           Verdict.ACCEPTED if right else Verdict.WRONG_ANSWER)

    def _coding(self, question: GradableQuestion, answer: Answer, options: GradingOptions) -> GradeResult:
        program = answer.code.strip()
        cases, revealed = [], None
        for index, case in enumerate(question.coding.test_cases):
            passed = program == "pass" or (program == "samples" and case.is_sample)
            actual = case.expected_output if passed else f"wrong-{index}"
            cases.append(CaseOutcome(index, passed, not case.is_sample,
                                     Verdict.ACCEPTED if passed else Verdict.WRONG_ANSWER,
                                     input=None if not case.is_sample else case.input,
                                     expected_output=None if not case.is_sample else case.expected_output,
                                     actual_output=None if not case.is_sample else actual))
            if not passed and not case.is_sample and options.reveal_first_hidden_failure and revealed is None:
                revealed = RevealedCase(index, case.input, case.expected_output, actual)
        passed = sum(1 for c in cases if c.passed)
        total = len(cases)
        score = round(question.marks * passed / total, 4) if total else question.marks
        verdict = Verdict.ACCEPTED if passed == total else (Verdict.PARTIAL if passed else Verdict.WRONG_ANSWER)
        return GradeResult(score, question.marks, verdict, passed, total, tuple(cases), revealed=revealed)

    def run_code(self, key: CodingKey, language: Language, code: str, stdins: Sequence[str]) -> list[CaseResult]:
        if code.strip() == "crash":
            return [CaseResult(CaseStatus.RUNTIME_ERROR, stderr="boom", exit_code=1) for _ in stdins]
        return [CaseResult(CaseStatus.OK, stdout=f"out:{s}" if code.strip() != "fail" else "nope") for s in stdins]

    def outputs_match(self, actual: str, expected: str) -> bool:
        return actual.strip() == expected.strip()

    def expected_outputs(self, key: CodingKey, language: Language, editorial_code: str,
                         inputs: Sequence[str]) -> list[CaseResult]:
        return [CaseResult(CaseStatus.OK, stdout=f"out:{s}") for s in inputs]


@dataclass
class _Job:
    view: JobView
    spec: JobSpec


class InlineJobs:
    """JobQueue + JobHandlerRegistry: runs jobs inline, or holds them (``hold = True``) until ``release()``."""

    def __init__(self) -> None:
        self.handlers: dict[str, Any] = {}
        self.jobs: dict[str, _Job] = {}
        self.specs: list[JobSpec] = []
        self.hold = False

    def register(self, kind: str, handler) -> None:
        self.handlers[kind] = handler

    def submit(self, spec: JobSpec, *, wait_seconds: float = 25.0) -> JobView:
        self.specs.append(spec)
        if spec.dedupe_key:
            for job in self.jobs.values():
                if job.spec.dedupe_key == spec.dedupe_key and job.spec.owner == spec.owner:
                    return job.view
        if spec.supersede_scope:
            for job in self.jobs.values():
                if job.spec.supersede_scope == spec.supersede_scope and job.view.state is JobState.QUEUED:
                    job.view = JobView(job.view.id, job.view.kind, JobState.SUPERSEDED)
        job = _Job(JobView(new_id("job"), spec.kind, JobState.QUEUED, position=1), spec)
        self.jobs[job.view.id] = job
        if not self.hold:
            self._run(job)
        return job.view

    def release(self) -> None:
        for job in list(self.jobs.values()):
            if job.view.state is JobState.QUEUED:
                self._run(job)

    def _run(self, job: _Job) -> None:
        context = JobContext(job.view.id, job.spec.kind, job.spec.payload, job.spec.owner, 1)
        try:
            result = self.handlers[job.spec.kind](context)
            job.view = JobView(job.view.id, job.spec.kind, JobState.DONE, result=result)
        except JobRejected as exc:
            job.view = JobView(job.view.id, job.spec.kind, JobState.FAILED, error=JobError(exc.code, exc.message,
                                                                                            exc.status))
        except AppError as exc:
            job.view = JobView(job.view.id, job.spec.kind, JobState.FAILED,
                               error=JobError(exc.code, exc.message, exc.status))

    def get(self, job_id: str, *, owner: str) -> JobView:
        job = self.jobs.get(job_id)
        if job is None or job.spec.owner != owner:
            raise NotFound("Job not found")
        return job.view

    def drain(self, *, seconds: float = 10.0) -> int:
        queued = [j for j in self.jobs.values() if j.view.state is JobState.QUEUED]
        self.release()
        return len(queued)


_COLLECTION = re.compile(r"db\.(\w+)")


class FakeMongoEngine:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []

    def run(self, query: str, collections: Mapping[str, Sequence[Mapping[str, Any]]], *,
            limit: int = 100) -> MongoQueryResult:
        self.calls.append((query, {k: list(v) for k, v in collections.items()}))
        match = _COLLECTION.search(query)
        if not match or match.group(1) not in collections:
            raise QueryFailed("Unknown collection")
        docs = [dict(d) for d in collections[match.group(1)]]
        return MongoQueryResult(docs[:limit], "find", match.group(1), 1.0, truncated=len(docs) > limit)


class FakeSqlEngine:
    def run(self, script: str, tables: Mapping[str, Sequence[Mapping[str, Any]]], *, limit: int = 500,
            aliases=None) -> SqlQueryResult:
        match = re.search(r"from\s+(\w+)", script, re.IGNORECASE)
        if not match or match.group(1) not in tables:
            raise QueryFailed("no such table")
        rows = list(tables[match.group(1)])
        columns = list(rows[0]) if rows else []
        return SqlQueryResult(columns, [[r.get(c) for c in columns] for r in rows[:limit]], "select", 1.0,
                              truncated=len(rows) > limit)


class FakeExecutor:
    def __init__(self) -> None:
        self.prewarmed: list[tuple[Language, ...]] = []

    def execute(self, request):
        raise AssertionError("exam runs go through the grader")

    def languages(self) -> tuple[Language, ...]:
        return tuple(Language)

    def prewarm(self, languages: Iterable[Language] = ()) -> None:
        self.prewarmed.append(tuple(languages))

    def wait_ready(self, languages: Iterable[Language], timeout: float) -> list[Language]:
        return list(languages)


@dataclass
class FakeLedger:
    counted: dict[tuple[str, str], ViolationCounts] = field(default_factory=dict)

    def counts(self, room_id: str, student_ids: list[str]) -> dict[str, ViolationCounts]:
        return {sid: self.counted[(room_id, sid)] for sid in student_ids if (room_id, sid) in self.counted}


class FakeMedia:
    """MediaScopes + MediaLibrary."""

    def __init__(self) -> None:
        self.policies: dict[str, MediaAccessPolicy] = {}
        self.items: dict[str, MediaRef] = {}

    def register(self, scope_kind: str, policy: MediaAccessPolicy) -> None:
        self.policies[scope_kind] = policy

    def add(self, media_id: str, room_id: str) -> None:
        self.items[media_id] = MediaRef(media_id, f"/api/v1/media/{media_id}", "image/png", "pic.png", 10, "exam",
                                        room_id)

    def describe(self, media_ids: list[str]) -> dict[str, MediaRef]:
        return {m: self.items[m] for m in media_ids if m in self.items}

    def delete_scope(self, scope_kind: str, scope_id: str) -> int:
        return 0
