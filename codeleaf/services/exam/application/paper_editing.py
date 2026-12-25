"""Replacing the exam paper: revision rules, media checks and the answer keys it invalidates."""

from __future__ import annotations

from codeleaf.common.clock import Clock
from codeleaf.common.errors import ServiceUnavailable, ValidationFailed
from codeleaf.common.ids import new_id
from codeleaf.common.security import Principal
from codeleaf.contracts.query_engines import QueryFailed
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.answer_keys import AnswerKeyFreezer
from codeleaf.services.exam.application.ports import AnswerKeyRepository, ExamEditor
from codeleaf.services.exam.application.queries import MediaResolver
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.lifecycle import Lifecycle, Operation
from codeleaf.services.exam.domain.paper import PaperRevision, Question


class PaperEditor:
    """Saves a new paper revision and keeps the frozen answer keys in step with it."""

    def __init__(self, editor: ExamEditor, answer_keys: AnswerKeyRepository, access: ExamAccess,
                 freezer: AnswerKeyFreezer, clock: Clock, media: MediaResolver) -> None:
        self._editor = editor
        self._answer_keys = answer_keys
        self._access = access
        self._freezer = freezer
        self._clock = clock
        self._media = media

    def replace_paper(self, room_id: str, principal: Principal,
                      questions: tuple[Question, ...]) -> tuple[Exam, PaperRevision]:
        exam = self._access.as_mentor(room_id, principal)
        exam.require(Operation.EDIT_PAPER)
        self._check_media(questions)
        revision = exam.paper.revise(questions, version=new_id(), at=self._clock.now(), by=principal.user_id,
                                     dataset_ids=exam.dataset_ids)
        fresh_keys, emptied = [], []
        for question_id in revision.stale_answer_keys:
            question = revision.paper.question(question_id)
            if not question.query.expected_query.strip():
                emptied.append(question_id)
                continue
            try:
                fresh_keys.append(self._freezer.compute(exam, question))
            except QueryFailed as exc:
                raise ValidationFailed(f"Question {question_id}: the expected query failed: {exc.message}",
                                       details={"questionId": question_id}) from exc
            except ServiceUnavailable:
                emptied.append(question_id)   # no engine: the mentor freezes it later
        if not self._editor.save_paper(exam.room_id, revision.paper, unconfirm_schedule=revision.substantive,
                                       allowed_statuses=Lifecycle.permitted(Operation.EDIT_PAPER)):
            self._access.exam(exam.room_id).require(Operation.EDIT_PAPER)
        self._answer_keys.delete(exam.room_id, [*revision.dropped_answer_keys, *emptied])
        self._freezer.store(exam, fresh_keys)
        return self._access.exam(exam.room_id), revision

    def _check_media(self, questions: tuple[Question, ...]) -> None:
        wanted = sorted({media_id for q in questions for media_id in q.media_ids})
        if not wanted or not self._media.available():
            return   # without the media service any id is accepted
        known = self._media.describe_questions(questions)
        unknown = [media_id for media_id in wanted if media_id not in known]
        if unknown:
            raise ValidationFailed(f"Unknown media: {unknown[0]}", details={"mediaIds": unknown})
