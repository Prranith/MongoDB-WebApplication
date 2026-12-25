"""Review requests and results."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from codeleaf.services.assistant.domain.errors import CodeTooLarge, EmptyCode

MAX_CODE_CHARS = 120_000
DEFAULT_INSTRUCTION = "Review this code and suggest improvements."
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


def _one_line(value: str, maximum: int, default: str) -> str:
    cleaned = " ".join(_CONTROL.sub(" ", value or "").split())[:maximum]
    return cleaned or default


@dataclass(frozen=True)
class ReviewRequest:
    code: str
    language: str = "mongodb"
    filename: str = "Untitled"
    instruction: str = DEFAULT_INSTRUCTION
    auto_fix: bool = False

    @classmethod
    def create(cls, *, code: str, language: str | None, filename: str | None, instruction: str | None,
               auto_fix: bool) -> ReviewRequest:
        if not (code or "").strip():
            raise EmptyCode()
        if len(code) > MAX_CODE_CHARS:
            raise CodeTooLarge(MAX_CODE_CHARS)
        return cls(
            code=code,
            language=_one_line(language or "", 40, "mongodb"),
            filename=_one_line(filename or "", 180, "Untitled"),
            instruction=(instruction or "").strip()[:2000] or DEFAULT_INSTRUCTION,
            auto_fix=bool(auto_fix),
        )


@dataclass(frozen=True)
class LineNote:
    line: int | None
    note: str


@dataclass(frozen=True)
class ReviewContent:
    """What the model said, after tolerant parsing."""

    summary: str
    suggestion: str
    corrected_code: str = ""
    line_notes: tuple[LineNote, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class Review:
    provider: str
    content: ReviewContent
