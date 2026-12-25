"""The exam paper as the admin console reads it (``ExamAdmin.exam_paper``)."""

from __future__ import annotations

from codeleaf.contracts.exam import ExamAdmin
from codeleaf.services.exam.tests.conftest import CODING, MCQ, ExamWorld


def test_admin_reads_the_paper_with_answers_and_history(world: ExamWorld) -> None:
    world.live_exam(MCQ, CODING)
    admin: ExamAdmin = world.harness.container.resolve(ExamAdmin)

    paper = admin.exam_paper(world.room)

    assert [q["id"] for q in paper["questions"]] == ["q1", "q2"]
    assert "correctOptions" in paper["questions"][0]["mcq"]           # the mentor's view, with answers
    assert paper["datasets"] == [] and paper["mediaIds"] == []
    assert paper["paperAudit"] and paper["paperAudit"][0]["questionCount"] == 2
    assert paper["paperVersion"] == paper["paperAudit"][0]["paperVersion"]
    assert admin.exam_paper("00000000000") is None
