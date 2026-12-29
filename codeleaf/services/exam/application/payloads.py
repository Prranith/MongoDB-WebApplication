"""JSON payloads handed to job handlers (job payloads must be plain JSON).

The ``exam.run`` and ``exam.grade`` payloads are typed value objects with a
codec (``to_payload`` / ``from_payload``), so the producer (``Runs``,
``Submissions``) and the consumer (``RunJobHandler``, ``GradingJob``) share one
definition of the wire format instead of repeating its keys.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any

from codeleaf.common.clock import iso
from codeleaf.common.errors import ValidationFailed
from codeleaf.services.exam.domain.submission import SubmittedAnswer


def answer_to_payload(answer: SubmittedAnswer) -> dict[str, Any]:
    return {"selectedOptions": list(answer.selected_options), "code": answer.code, "language": answer.language,
            "query": answer.query}


def answer_from_payload(data: Mapping[str, Any]) -> SubmittedAnswer:
    try:
        options = tuple(int(i) for i in data.get("selectedOptions") or ())
    except (TypeError, ValueError) as exc:
        raise ValidationFailed("selectedOptions must be option indexes") from exc
    return SubmittedAnswer(options, str(data.get("code") or ""), str(data.get("language") or ""),
                           str(data.get("query") or ""))


class RunOp(str, Enum):
    """The kinds of ``exam.run`` job."""

    SAMPLES = "samples"      # student code on the question's sample cases
    CUSTOM = "custom"        # student code and the editorial on custom inputs
    EXPECTED = "expected"    # the mentor's editorial, to prepare expected outputs


@dataclass(frozen=True)
class RunJobPayload:
    """The ``exam.run`` job payload (Value Object + codec)."""

    op: RunOp
    room_id: str
    language: str
    code: str
    stdins: tuple[str, ...] = ()
    question_id: str = ""
    template_type: str = ""
    driver_code: str = ""

    def to_payload(self) -> dict[str, Any]:
        if self.op is RunOp.EXPECTED:
            return {"op": self.op.value, "roomId": self.room_id, "language": self.language, "code": self.code,
                    "templateType": self.template_type, "driverCode": self.driver_code, "stdins": list(self.stdins)}
        return {"op": self.op.value, "roomId": self.room_id, "questionId": self.question_id,
                "language": self.language, "code": self.code, "stdins": list(self.stdins)}

    @classmethod
    def from_payload(cls, data: Mapping[str, Any]) -> RunJobPayload:
        """Raises ``ValueError`` for an unknown ``op``."""
        op = RunOp(str(data.get("op")))
        return cls(op=op, room_id=str(data["roomId"]), language=str(data["language"]), code=data["code"],
                   stdins=tuple(data.get("stdins") or ()), question_id=str(data.get("questionId") or ""),
                   template_type=str(data.get("templateType") or ""),
                   driver_code=data.get("driverCode") or "")


@dataclass(frozen=True)
class GradeJobPayload:
    """The ``exam.grade`` job payload (Value Object + codec); ``answer`` stays JSON until checked.

    ``submitted_at`` is when the student handed the answer in: a job may run much later, or again.
    """

    room_id: str
    student_id: str
    question_id: str
    answer: Mapping[str, Any] = field(default_factory=dict)
    dry_run: bool = False
    submitted_at: datetime | None = None

    def to_payload(self) -> dict[str, Any]:
        return {"roomId": self.room_id, "studentId": self.student_id, "questionId": self.question_id,
                "answer": dict(self.answer), "dryRun": self.dry_run,
                **({"submittedAt": iso(self.submitted_at)} if self.submitted_at else {})}

    @classmethod
    def from_payload(cls, data: Mapping[str, Any]) -> GradeJobPayload:
        return cls(room_id=str(data["roomId"]), student_id=str(data["studentId"]),
                   question_id=str(data["questionId"]), answer=dict(data.get("answer") or {}),
                   dry_run=bool(data.get("dryRun")),
                   submitted_at=datetime.fromisoformat(data["submittedAt"]) if data.get("submittedAt") else None)
