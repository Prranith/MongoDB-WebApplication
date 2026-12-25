"""Exam results as CSV sheets for spreadsheets.

UTF-8 with a BOM so Excel shows names in any script, and every text cell is
neutralised against formula injection (a student named ``=HYPERLINK(...)``).
"""

from __future__ import annotations

import csv
import io
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any, Protocol

COLUMNS = ("Rank", "Name", "Roll No", "Branch", "Section", "Score", "Max Score", "Answered", "Correct",
           "Finished", "Fullscreen Exits", "Copy/Paste Attempts", "Total Flags", "Blocked", "Block Reason")
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


class ResultLine(Protocol):
    rank: int
    name: str
    roll_no: str
    branch: str
    section: str
    score: float
    answered: int
    correct: int
    finished: bool
    removed_reason: str
    fullscreen_exits: int
    copy_paste_attempts: int


def flags(row: ResultLine) -> int:
    """Suspicious events: fullscreen exits plus copy/paste attempts."""
    return int(row.fullscreen_exits or 0) + int(row.copy_paste_attempts or 0)


def is_blocked(row: ResultLine) -> bool:
    return bool(row.removed_reason)


def is_clean(row: ResultLine) -> bool:
    """A clean student has no proctoring flags and was never blocked."""
    return flags(row) == 0 and not is_blocked(row)


def display_number(value: float | None) -> float | int:
    """``40`` for 40.0, ``4.33`` for 4.333: how scores and marks are shown in emails and sheets."""
    number = float(value or 0)
    return int(number) if number.is_integer() else round(number, 2)


@dataclass(frozen=True)
class ResultsStats:
    """Headline numbers of an exam's results (a Value Object built by :meth:`of`)."""

    students: int
    clean: int
    flagged: int
    blocked: int
    average: float
    top: int | float

    @classmethod
    def of(cls, rows: Sequence[ResultLine]) -> ResultsStats:
        clean = sum(1 for row in rows if is_clean(row))
        scores = [float(row.score or 0) for row in rows]
        return cls(students=len(rows), clean=clean, flagged=len(rows) - clean,
                   blocked=sum(1 for row in rows if is_blocked(row)),
                   average=round(sum(scores) / len(scores), 1) if scores else 0,
                   top=display_number(max(scores)) if scores else 0)


def csv_safe(value: Any) -> Any:
    if isinstance(value, str) and value.startswith(_FORMULA_PREFIXES):
        return "'" + value
    return value


def results_csv(rows: Iterable[ResultLine], max_score: float) -> bytes:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(COLUMNS)
    for row in rows:
        writer.writerow([csv_safe(value) for value in (
            row.rank, row.name, row.roll_no, row.branch, row.section, display_number(row.score),
            display_number(max_score), row.answered, row.correct, "Yes" if row.finished else "No", row.fullscreen_exits,
            row.copy_paste_attempts, flags(row), "Yes" if is_blocked(row) else "No", row.removed_reason)])
    return ("\ufeff" + buffer.getvalue()).encode("utf-8")
