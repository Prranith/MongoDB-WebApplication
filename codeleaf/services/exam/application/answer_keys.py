"""Frozen answer keys: the expected result of a query question, computed once and stored."""

from __future__ import annotations

from collections.abc import Sequence

from codeleaf.common.clock import Clock
from codeleaf.common.errors import ValidationFailed
from codeleaf.common.security import Principal
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.ports import AnswerKeyRepository
from codeleaf.services.exam.application.query_runtime import DatasetLoader, QueryEngines
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.domain.datasets import ANSWER_KEY_LIMIT, AnswerKey
from codeleaf.services.exam.domain.errors import AnswerKeyMissing
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import Operation
from codeleaf.services.exam.domain.paper import Question


class AnswerKeyFreezer:
    """Runs a query question's expected query once and stores the result (one place, one cap)."""

    def __init__(self, keys: AnswerKeyRepository, loader: DatasetLoader, engines: QueryEngines, clock: Clock,
                 retention: RetentionKeeper) -> None:
        self._keys = keys
        self._loader = loader
        self._engines = engines
        self._clock = clock
        self._retention = retention

    def compute(self, exam: Exam, question: Question) -> AnswerKey:
        part = question.query
        if part is None or not part.expected_query.strip() or not part.dataset_ids:
            raise ValidationFailed(f"Question {question.id}: give the expected query and at least one dataset")
        outcome = self._engines.run(question.type, part.expected_query,
                                    self._loader.collections(exam, part.dataset_ids), limit=ANSWER_KEY_LIMIT)
        if outcome.truncated:
            raise ValidationFailed(f"Question {question.id}: the expected answer has more than {ANSWER_KEY_LIMIT} "
                                   "rows; narrow the query")
        return AnswerKey(question.id, question.type.value, part.expected_query, part.dataset_ids, outcome.count,
                         documents=outcome.documents, columns=outcome.columns, rows=outcome.rows,
                         frozen_at=self._clock.now())

    def store(self, exam: Exam, keys: Sequence[AnswerKey]) -> None:
        expire_at = self._retention.expire_at(exam)
        for key in keys:
            self._keys.put(exam.room_id, key, expire_at=expire_at)

    def freeze(self, exam: Exam, question: Question) -> AnswerKey:
        key = self.compute(exam, question)
        self.store(exam, [key])
        return key


class AnswerKeys:
    """The mentor's answer-key actions: freeze one now, read the stored one."""

    def __init__(self, keys: AnswerKeyRepository, access: ExamAccess, freezer: AnswerKeyFreezer) -> None:
        self._keys = keys
        self._access = access
        self._freezer = freezer

    def freeze(self, room_id: str, principal: Principal, question_id: str) -> AnswerKey:
        exam = self._access.as_mentor(room_id, principal)
        exam.require(Operation.EDIT_PAPER)
        question = exam.paper.question(question_id)
        if not question.is_query:
            raise ValidationFailed("Only query questions have a frozen answer")
        return self._freezer.freeze(exam, question)

    def get(self, room_id: str, principal: Principal, question_id: str) -> AnswerKey:
        exam = self._access.as_mentor(room_id, principal)
        exam.paper.question(question_id)
        key = self._keys.get(exam.room_id, question_id)
        if key is None:
            raise AnswerKeyMissing()
        return key

    def expected_preview(self, room_id: str, principal: Principal, question_id: str) -> AnswerKey:
        """The stored key for the mentor or a participant; callers expose only its first rows."""
        viewer = self._access.as_mentor_or_participant(room_id, principal)
        question = viewer.exam.paper.question(question_id)
        key = self._keys.get(viewer.exam.room_id, question.id) if question.is_query else None
        if key is None:
            raise AnswerKeyMissing()
        return key
