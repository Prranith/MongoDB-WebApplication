from __future__ import annotations

from typing import Literal

from pydantic import ConfigDict, Field

from codeleaf.common.http.schema import ApiModel
from codeleaf.services.assistant.domain.model import DEFAULT_INSTRUCTION, Review
from codeleaf.services.assistant.domain.turn import MAX_MESSAGE_CHARS, Mode, TurnRequest, TurnResult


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


class SelectionIn(ApiModel):
    start_line: int
    end_line: int


class HistoryTurnIn(ApiModel):
    role: Literal["user", "assistant"]
    text: str = Field(default="", max_length=20_000)


class TurnIn(ApiModel):
    # A file's leading and trailing blank lines are part of it, so nothing here is trimmed.
    model_config = ConfigDict(str_strip_whitespace=False)

    message: str = Field(max_length=MAX_MESSAGE_CHARS)
    mode: Mode = Mode.ASK
    # Null: no file attached. Length-checked by the domain so oversized files get 413, not 422.
    code: str | None = None
    language: str = Field(default="text", max_length=40)
    filename: str = Field(default="Untitled", max_length=180)
    selection: SelectionIn | None = None
    # Older turns than the domain keeps are ignored.
    history: list[HistoryTurnIn] = Field(default_factory=list, max_length=100)

    def to_request(self) -> TurnRequest:
        chosen = self.selection
        return TurnRequest.create(
            message=self.message, mode=self.mode, code=self.code, language=self.language, filename=self.filename,
            selection=(chosen.start_line, chosen.end_line) if chosen else None,
            history=[(turn.role, turn.text) for turn in self.history])


class TurnOut(ApiModel):
    model_config = ConfigDict(str_strip_whitespace=False)

    provider: str
    reply: str
    code: str                     # the complete changed file; empty when nothing changed
    applied: int
    rejected: list[str]           # why each change that could not be placed was left out
    truncated: bool

    @classmethod
    def of(cls, result: TurnResult) -> TurnOut:
        return cls(provider=result.provider, reply=result.reply, code=result.code, applied=result.applied,
                   rejected=list(result.rejected), truncated=result.truncated)
