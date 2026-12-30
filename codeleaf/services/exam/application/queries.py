"""Read side: the role-aware exam view and the cheap status poll."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from typing import Any

from codeleaf.common.clock import Clock
from codeleaf.common.security import Principal
from codeleaf.contracts.media import MediaLibrary, MediaRef
from codeleaf.services.exam.application.access import ExamAccess, Role
from codeleaf.services.exam.application.ports import AnswerKeyRepository
from codeleaf.services.exam.application.projections import ExamViews
from codeleaf.services.exam.application.warmup import LiveExamWarmup
from codeleaf.services.exam.domain.exam import Exam
from codeleaf.services.exam.domain.paper import Question


class MediaResolver:
    """Media references for a paper, when the media service is enabled.

    Wraps the optional media library (Adapter); without it every lookup is
    empty (Null Object behaviour), so callers never null-check the library.
    """

    def __init__(self, library: Callable[[], MediaLibrary | None]) -> None:
        self._library = library

    def available(self) -> bool:
        return self._library() is not None

    def describe_questions(self, questions: Iterable[Question]) -> Mapping[str, MediaRef]:
        ids = sorted({media_id for q in questions for media_id in q.media_ids})
        library = self._library()
        if not ids or library is None:
            return {}
        return library.describe(ids)

    def for_exam(self, exam: Exam) -> Mapping[str, MediaRef]:
        return self.describe_questions(exam.paper.questions)


class ExamQueries:
    def __init__(self, access: ExamAccess, answer_keys: AnswerKeyRepository, media: MediaResolver,
                 clock: Clock, warmup: LiveExamWarmup) -> None:
        self._access = access
        self._warmup = warmup
        self._answer_keys = answer_keys
        self._media = media
        self._clock = clock

    def view(self, room_id: str, principal: Principal) -> dict[str, Any]:
        viewer = self._access.viewer(room_id, principal)
        exam, now = viewer.exam, self._clock.now()
        if viewer.role is not Role.GUEST:
            self._warmup.ensure(exam)
        if viewer.role is Role.MENTOR:
            return ExamViews.mentor(exam, now, exam.member_count, self._media.for_exam(exam),
                                    self._answer_keys.for_room(exam.room_id))
        if viewer.role is Role.PARTICIPANT:
            return ExamViews.participant(exam, now, exam.member_count, self._media.for_exam(exam),
                                         viewer.participant)
        return ExamViews.guest(exam, now, exam.member_count)

    def status(self, room_id: str, principal: Principal) -> dict[str, Any]:
        viewer = self._access.viewer(room_id, principal)
        if viewer.role is not Role.GUEST:
            self._warmup.ensure(viewer.exam)
        return ExamViews.status(viewer.exam, self._clock.now(), viewer.participant)
