"""Applies the model's proposed edits to the user's file, or refuses them.

Every edit names the lines it replaces by quoting them. An edit is placed only
where those lines are found exactly once, so a misquoted or ambiguous edit is
reported back instead of landing in the wrong place. All edits are located in
the original file first and then applied together.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from codeleaf.services.assistant.domain.turn import Selection

NOT_FOUND = "the lines it replaces are not in the file"
AMBIGUOUS = "it matches more than one place in the file"
OVERLAPS = "it overlaps another change"
INCOMPLETE = "it was cut off"
MALFORMED = "it was not readable"
SHORTENED = "it left out part of the code"

#: "// ... rest of the code ...": the model skipped lines instead of writing them. Without a comment sign the dots
#: may also be JavaScript spread ("...rest,", "...(other as T)"), so there the words after them have to say it.
_SKIPPED = r"\(?\s*(?:the\s+)?(?:rest|existing|remaining|remainder|unchanged|other|same|previous|original)\b"
_ELISION = re.compile(
    rf"^\s*(?:(?:#|//|--|/\*|<!--|\*)\s*(?:\.\.\.|\u2026)\s*{_SKIPPED}"
    rf"|\u2026\s*{_SKIPPED}"
    rf"|\.\.\.\s+{_SKIPPED}(?!\s*[,;)}}\]])"
    rf"|\.\.\.{_SKIPPED}\s*(?:\.\.\.|(?:of|the|code|lines?|file|functions?|methods?|class|content|logic|body)\b))",
    re.IGNORECASE)


@dataclass(frozen=True)
class EditBlock:
    """Replace ``search`` with ``replace``; ``search=None`` replaces the whole file."""

    search: str | None
    replace: str
    problem: str = ""     # set when the block itself could not be read


@dataclass(frozen=True)
class EditOutcome:
    code: str
    applied: int
    rejected: tuple[str, ...]


@dataclass(frozen=True)
class _Placed:
    start: int             # 0-based first line
    end: int               # one past the last line
    lines: tuple[str, ...]


def apply_edits(code: str, blocks: Sequence[EditBlock], selection: Selection | None = None, *,
                excerpt: bool = False) -> EditOutcome:
    """``excerpt``: the model saw only a part of ``code``, so it cannot have written the whole file."""
    original = code.split("\n")
    placed: list[_Placed] = []
    rejected: list[str] = []
    for block in blocks:
        result = _place(block, original, selection, excerpt)
        if isinstance(result, str):
            rejected.append(result)
        elif result.lines == tuple(original[result.start:result.end]):
            continue                                   # changes nothing
        elif any(result.start < other.end and other.start < result.end for other in placed):
            rejected.append(OVERLAPS)
        else:
            placed.append(result)
    lines = list(original)
    for edit in sorted(placed, key=lambda item: item.start, reverse=True):
        lines[edit.start:edit.end] = edit.lines
    return EditOutcome("\n".join(lines), len(placed), tuple(rejected))


def _place(block: EditBlock, original: list[str], selection: Selection | None, excerpt: bool) -> _Placed | str:
    if block.problem:
        return block.problem
    replacement = block.replace.split("\n") if block.replace else []
    if _elides(replacement, original) or (excerpt and block.search is None):
        return SHORTENED
    if block.search is None:
        return _Placed(0, len(original), tuple(_keep_final_newline(replacement, original) or [""]))
    wanted = block.search.split("\n")
    if not block.search.strip():
        # Nothing quoted: only an empty file has one obvious place for it.
        return NOT_FOUND if any(line.strip() for line in original) else _Placed(0, len(original), tuple(replacement))
    for same, adjust in ((_exact, None), (_same_but_trailing_space, None), (_same_but_indent, _reindent)):
        starts = [at for at in range(len(original) - len(wanted) + 1)
                  if same(original[at:at + len(wanted)], wanted)]
        if len(starts) > 1 and selection is not None:
            starts = [at for at in starts if at + 1 <= selection.end and at + len(wanted) >= selection.start] or starts
        if len(starts) > 1:
            return AMBIGUOUS
        if starts:
            at = starts[0]
            found = original[at:at + len(wanted)]
            return _Placed(at, at + len(wanted), tuple(adjust(found, wanted, replacement) if adjust else replacement))
    return NOT_FOUND


def _exact(found: list[str], wanted: list[str]) -> bool:
    return found == wanted


def _same_but_trailing_space(found: list[str], wanted: list[str]) -> bool:
    return all(a.rstrip() == b.rstrip() for a, b in zip(found, wanted, strict=True))


def _same_but_indent(found: list[str], wanted: list[str]) -> bool:
    """The model dropped or added one and the same indentation on every line."""
    return (all(a.strip() == b.strip() for a, b in zip(found, wanted, strict=True))
            and _indent_shift(found, wanted) is not None)


def _indent_shift(found: list[str], wanted: list[str]) -> tuple[str, str] | None:
    """(indent to remove, indent to add) that turns ``wanted`` into ``found``; None if lines disagree."""
    shifts = set()
    for real, quoted in zip(found, wanted, strict=True):
        if not real.strip():
            continue
        have, need = _indent(quoted), _indent(real)
        if need.endswith(have):
            shifts.add(("", need[:len(need) - len(have)]))
        elif have.endswith(need):
            shifts.add((have[:len(have) - len(need)], ""))
        else:
            return None
    return shifts.pop() if len(shifts) == 1 else None


def _reindent(found: list[str], wanted: list[str], replacement: list[str]) -> list[str]:
    remove, add = _indent_shift(found, wanted) or ("", "")
    return [add + (line[len(remove):] if line.startswith(remove) else line.lstrip()) if line.strip() else line
            for line in replacement]


def _indent(line: str) -> str:
    return line[:len(line) - len(line.lstrip())]


def _elides(replacement: list[str], original: list[str]) -> bool:
    known = {line.strip() for line in original}
    return any(_ELISION.match(line) and line.strip() not in known for line in replacement)


def _keep_final_newline(replacement: list[str], original: list[str]) -> list[str]:
    """A whole-file answer rarely says whether the file ends with a newline; the user's file does."""
    lines = list(replacement)
    while lines and lines[-1] == "":
        lines.pop()
    trailing = 0
    while trailing < len(original) and original[-1 - trailing] == "":
        trailing += 1
    return lines + [""] * (trailing if trailing < len(original) else 0)
