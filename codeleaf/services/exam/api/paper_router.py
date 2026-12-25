"""The question paper: questions, datasets, frozen answer keys, expected outputs (mentor side)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request, Response

from codeleaf.services.exam.api.common import PREFIX, RoomId, User, work_response
from codeleaf.services.exam.api.schemas import DatasetIn, PaperIn, TestCaseOutputsIn
from codeleaf.services.exam.application.projections import answer_key_view, dataset_view, expected_preview_view
from codeleaf.services.exam.application.services import ExamServices


def build_paper_router(services: ExamServices) -> APIRouter:
    router = APIRouter(prefix=PREFIX, tags=["exam paper"])

    @router.put("/{exam_id}/questions")
    def replace_questions(room_id: RoomId, body: PaperIn, user: User) -> dict[str, Any]:
        exam, revision = services.paper.replace_paper(room_id, user, body.to_domain())
        view = services.queries.view(exam.room_id, user)
        return {"paperVersion": exam.paper.version, "questionCount": len(exam.paper.questions),
                "changedQuestionIds": list(revision.changed_ids), "removedQuestionIds": list(revision.removed_ids),
                "schedule": view["schedule"], "questions": view["questions"]}

    @router.post("/{exam_id}/datasets", status_code=201)
    def upload_dataset(room_id: RoomId, body: DatasetIn, user: User) -> dict[str, Any]:
        return dataset_view(services.datasets.upload(room_id, user, body.name, body.documents))

    @router.delete("/{exam_id}/datasets/{dataset_id}", status_code=204)
    def delete_dataset(room_id: RoomId, dataset_id: str, user: User) -> Response:
        services.datasets.delete(room_id, user, dataset_id)
        return Response(status_code=204)

    @router.get("/{exam_id}/datasets/{dataset_id}/schema")
    def dataset_schema(room_id: RoomId, dataset_id: str, user: User) -> dict[str, Any]:
        return services.datasets.schema(room_id, user, dataset_id)

    @router.put("/{exam_id}/questions/{question_id}/answer-key")
    def freeze_answer_key(room_id: RoomId, question_id: str, user: User) -> dict[str, Any]:
        return answer_key_view(services.answer_keys.freeze(room_id, user, question_id))

    @router.get("/{exam_id}/questions/{question_id}/answer-key")
    def preview_answer_key(room_id: RoomId, question_id: str, user: User) -> dict[str, Any]:
        return answer_key_view(services.answer_keys.get(room_id, user, question_id))

    @router.get("/{exam_id}/questions/{question_id}/expected-preview")
    def expected_preview(room_id: RoomId, question_id: str, user: User) -> dict[str, Any]:
        """The first rows of a query question's expected result, for the mentor and the exam's students."""
        return expected_preview_view(services.answer_keys.expected_preview(room_id, user, question_id))

    @router.post("/{exam_id}/test-case-outputs")
    async def test_case_outputs(room_id: RoomId, body: TestCaseOutputsIn, user: User, request: Request):
        return await work_response(request, lambda: services.runs.expected_outputs(
            room_id, user, language=body.language, editorial_code=body.editorial_code,
            template_type=body.template_type, driver_code=body.driver_code, inputs=body.inputs))

    return router
