from __future__ import annotations

from pydantic import Field

from codeleaf.common.http.schema import ApiModel
from codeleaf.services.assistant.domain.model import DEFAULT_INSTRUCTION, Review


class ReviewIn(ApiModel):
    # ``code`` is length-checked by the domain so oversized files get 413, not 422.
    code: str = ""
    language: str = Field(default="mongodb", max_length=40)
    filename: str = Field(default="Untitled", max_length=180)
    instruction: str = Field(default=DEFAULT_INSTRUCTION, max_length=2000)
    auto_fix: bool = False


class LineNoteOut(ApiModel):
    line: int | None
    note: str


class ReviewOut(ApiModel):
    provider: str
    summary: str
    suggestion: str
    corrected_code: str
    line_notes: list[LineNoteOut]

    @classmethod
    def of(cls, review: Review) -> ReviewOut:
        content = review.content
        return cls(provider=review.provider, summary=content.summary, suggestion=content.suggestion,
                   corrected_code=content.corrected_code,
                   line_notes=[LineNoteOut(line=n.line, note=n.note) for n in content.line_notes])
