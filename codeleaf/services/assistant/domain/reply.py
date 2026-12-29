"""Reads the model's reply as it arrives: prose for the user, and edit blocks.

In edit mode the reply is Markdown with blocks in it::

    <<<<<<< SEARCH            or, for a whole file:   <<<<<<< FILE
    lines to replace                                  every line
    =======                                           >>>>>>> FILE
    new lines
    >>>>>>> REPLACE

The scanner takes the text in pieces of any size, hands prose on as soon as a
line cannot be the start of a block, and never lets block text reach the user.
A block that was not closed is kept as a cut-off edit, never as a change.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass
from enum import Enum, auto

from codeleaf.services.assistant.domain.edits import INCOMPLETE, MALFORMED, EditBlock

_SEARCH = re.compile(r"^\s*<{5,9}\s*SEARCH\b.*$")
_FILE = re.compile(r"^\s*<{5,9}\s*FILE\b.*$")
_DIVIDER = re.compile(r"^\s*={5,9}\s*$")
_REPLACED = re.compile(r"^\s*>{5,9}\s*REPLACE\b.*$")
_FILE_END = re.compile(r"^\s*>{5,9}\s*(?:FILE|REPLACE)\b.*$")
_FENCE = re.compile(r"^\s*(?:```|~~~)[\w+#.-]*\s*$")


class _In(Enum):
    PROSE = auto()
    SEARCH = auto()
    REPLACE = auto()
    FILE = auto()


@dataclass(frozen=True)
class Prose:
    text: str


@dataclass(frozen=True)
class EditStarted:
    number: int


Event = Prose | EditStarted


class ReplyScanner:
    def __init__(self, *, edits: bool) -> None:
        self._edits = edits
        self._state = _In.PROSE
        self._pending = ""                     # the line still being received
        self._sent = 0                         # how much of it was already handed on
        self._held_fence: str | None = None    # "```" that may only be wrapping an edit block
        self._wrapped = False                  # inside such a fence: its closing line is dropped too
        self._search: list[str] = []
        self._replace: list[str] = []
        self._dividers = 0
        self._prose: list[str] = []
        self.blocks: list[EditBlock] = []

    @property
    def prose(self) -> str:
        return "".join(self._prose).strip()

    def feed(self, text: str) -> Iterator[Event]:
        if not self._edits:
            yield from self._say(text)
            return
        self._pending += text.replace("\r\n", "\n")
        while "\n" in self._pending:
            line, self._pending = self._pending.split("\n", 1)
            yield from self._line(line, self._sent)
            self._sent = 0
        yield from self._start_of_line()

    def finish(self) -> Iterator[Event]:
        """The reply is complete (or was cut off): settle what is still open."""
        if self._pending:
            line, self._pending = self._pending, ""
            yield from self._line(line, self._sent, last=True)
            self._sent = 0
        if self._held_fence is not None:
            held, self._held_fence = self._held_fence, None
            yield from self._say(held)
        if self._state is not _In.PROSE:
            self._close(INCOMPLETE)

    # Lines ---------------------------------------------------------------------------
    def _line(self, line: str, sent: int, *, last: bool = False) -> Iterator[Event]:
        if self._state is _In.PROSE:
            yield from self._prose_line(line, sent, "" if last else "\n")
        elif self._state is _In.SEARCH:
            if _DIVIDER.match(line):
                self._state = _In.REPLACE
            elif _REPLACED.match(line):
                self._close(MALFORMED)
            else:
                self._search.append(line)
        elif self._state is _In.REPLACE:
            if _REPLACED.match(line):
                # A second divider means "=======" is part of the code: where the halves split is a guess.
                self._close(MALFORMED if self._dividers else "")
            else:
                self._dividers += bool(_DIVIDER.match(line))
                self._replace.append(line)
        elif _FILE_END.match(line):
            self._close("")
        else:
            self._replace.append(line)

    def _prose_line(self, line: str, sent: int, end: str) -> Iterator[Event]:
        if not sent:
            opens = _In.SEARCH if _SEARCH.match(line) else _In.FILE if _FILE.match(line) else None
            if opens is not None:
                self._wrapped = self._wrapped or self._held_fence is not None
                self._held_fence = None
                self._state = opens
                yield EditStarted(len(self.blocks) + 1)
                return
            if self._wrapped and _FENCE.match(line):
                self._wrapped = False
                return
            if self._wrapped and not line.strip():
                return
        if self._held_fence is not None:
            held, self._held_fence = self._held_fence, None
            yield from self._say(held)
        if not sent and _FENCE.match(line) and end:
            self._held_fence = line + end
            return
        yield from self._say(line[sent:] + end)

    def _start_of_line(self) -> Iterator[Event]:
        """Hand on an unfinished prose line once it can no longer turn into a marker or a fence."""
        if self._state is not _In.PROSE or self._held_fence is not None or self._wrapped:
            return
        start = self._pending.lstrip()
        if not start or start[0] in "<`~":
            return
        yield from self._say(self._pending[self._sent:])
        self._sent = len(self._pending)

    def _say(self, text: str) -> Iterator[Event]:
        if text:
            self._prose.append(text)
            yield Prose(text)

    def _close(self, problem: str) -> None:
        whole_file = self._state is _In.FILE
        if whole_file and len(self._replace) > 1 and _FENCE.match(self._replace[0]) and _FENCE.match(self._replace[-1]):
            self._replace = self._replace[1:-1]
        search = None if whole_file else "\n".join(self._search)
        self.blocks.append(EditBlock(search, "\n".join(self._replace), problem))
        self._state = _In.PROSE
        self._search, self._replace, self._dividers = [], [], 0
