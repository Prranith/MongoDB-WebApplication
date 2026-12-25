"""ResultsStats and display_number: the pure numbers behind the results email."""

from __future__ import annotations

from codeleaf.contracts.exam import ResultRow
from codeleaf.services.notification.domain.results_sheet import ResultsStats, display_number


def _row(score: float, *, exits: int = 0, removed: str = "") -> ResultRow:
    return ResultRow(rank=1, student_id="s", name="n", roll_no="r", branch="b", section="s", score=score,
                     answered=1, correct=1, finished=True, removed_reason=removed, fullscreen_exits=exits)


def test_empty_results_are_all_zero() -> None:
    assert ResultsStats.of([]) == ResultsStats(students=0, clean=0, flagged=0, blocked=0, average=0, top=0)


def test_counts_clean_flagged_and_blocked_students() -> None:
    stats = ResultsStats.of([_row(90), _row(70, exits=1), _row(10, exits=3, removed="left fullscreen")])

    assert (stats.students, stats.clean, stats.flagged, stats.blocked) == (3, 1, 2, 1)
    assert stats.top == 90 and isinstance(stats.top, int)


def test_average_is_rounded_to_one_decimal_and_top_to_two() -> None:
    stats = ResultsStats.of([_row(10), _row(10), _row(10.333)])

    assert stats.average == 10.1
    assert stats.top == 10.33


def test_display_number_drops_a_zero_fraction() -> None:
    assert (display_number(40.0), display_number(4.333), display_number(None)) == (40, 4.33, 0)
