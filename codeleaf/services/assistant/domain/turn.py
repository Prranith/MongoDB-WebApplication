"""One turn of a conversation with the assistant: what the user sent and what came back."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from enum import Enum

from codeleaf.services.assistant.domain.errors import CodeTooLarge, EmptyCode, EmptyMessage
from codeleaf.services.assistant.domain.model import MAX_CODE_CHARS, one_line

MAX_MESSAGE_CHARS = 4000
#: How much of the conversation goes back to the model: the newest turns, each shortened, within one total.
MAX_HISTORY_TURNS = 12
MAX_HISTORY_TURN_CHARS = 2000
MAX_HISTORY_CHARS = 8000
#: With a selection, a file longer than this is sent as the lines around the selection.
EXCERPT_ABOVE_CHARS = 14_000
EXCERPT_MARGIN_LINES = 80

_NEWLINES = re.compile(r"\r\n?")


class Mode(str, Enum):
    ASK = "ask"      # answers only
    EDIT = "edit"    # may propose changes to the file; the user keeps or undoes each one


@dataclass(frozen=True)
class Selection:
    """1-based, inclusive lines of the file."""

    start: int
    end: int


@dataclass(frozen=True)
class HistoryTurn:
    role: str
    text: str


@dataclass(frozen=True)
class TurnRequest:
    message: str
    mode: Mode = Mode.ASK
    code: str = ""                      # always with "\n" line ends
    language: str = "text"
    filename: str = "Untitled"
    has_file: bool = True
    selection: Selection | None = None
    history: tuple[HistoryTurn, ...] = ()
    crlf: bool = False                  # the caller's file uses "\r\n"

    @classmethod
    def create(cls, *, message: str, mode: Mode, code: str | None, language: str | None, filename: str | None,
               selection: tuple[int, int] | None, history: Iterable[tuple[str, str]] = ()) -> TurnRequest:
        """``code=None`` means no file is attached (a general question)."""
        text = (message or "").strip()[:MAX_MESSAGE_CHARS]
        if not text:
            raise EmptyMessage()
        if code is None and mode is Mode.EDIT:
            raise EmptyCode()
        source = code or ""
        if len(source) > MAX_CODE_CHARS:
            raise CodeTooLarge(MAX_CODE_CHARS)
        normalised = _NEWLINES.sub("\n", source)
        return cls(
            message=text, mode=mode, code=normalised, language=one_line(language or "", 40, "text"),
            filename=one_line(filename or "", 180, "Untitled"), has_file=code is not None,
            selection=_selection(selection, normalised), history=_bounded(history),
            crlf="\r\n" in source and "\n" not in source.replace("\r\n", ""),
        )

    @property
    def line_count(self) -> int:
        return self.code.count("\n") + 1

    def window(self) -> tuple[int, int]:
        """The 1-based lines of the file the model reads: all of it, or those around the selection."""
        if self.selection is None or len(self.code) <= EXCERPT_ABOVE_CHARS:
            return 1, self.line_count
        return (max(1, self.selection.start - EXCERPT_MARGIN_LINES),
                min(self.line_count, self.selection.end + EXCERPT_MARGIN_LINES))

    @property
    def is_excerpt(self) -> bool:
        """The model reads only a part of the file."""
        return self.window() != (1, self.line_count)

    def lines(self, start: int, end: int) -> str:
        return "\n".join(self.code.split("\n")[start - 1:end])

    def restore_newlines(self, code: str) -> str:
        return code.replace("\n", "\r\n") if self.crlf else code


@dataclass(frozen=True)
class TurnResult:
    provider: str
    reply: str                          # Markdown
    code: str = ""                      # the complete changed file, when ``applied``
    applied: int = 0                    # changes placed in the file
    rejected: tuple[str, ...] = field(default_factory=tuple)   # why each other change was left out
    truncated: bool = False             # the answer stopped early


def _selection(lines: tuple[int, int] | None, code: str) -> Selection | None:
    if lines is None:
        return None
    last = code.count("\n") + 1
    start, end = sorted(lines)
    if start < 1 or start > last:
        return None
    return Selection(start, min(end, last))


def _bounded(history: Iterable[tuple[str, str]]) -> tuple[HistoryTurn, ...]:
    """The newest turns that fit, oldest first."""
    kept: list[HistoryTurn] = []
    room = MAX_HISTORY_CHARS
    for role, text in reversed(list(history)[-MAX_HISTORY_TURNS:]):
        short = (text or "").strip()[:MAX_HISTORY_TURN_CHARS]
        if not short:
            continue
        if len(short) > room:
            break
        room -= len(short)
        kept.append(HistoryTurn("assistant" if role == "assistant" else "user", short))
    return tuple(reversed(kept))
