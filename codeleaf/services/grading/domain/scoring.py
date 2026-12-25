"""Scoring rules. Marks always come from the stored question."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

from codeleaf.contracts.assessment import McqKey, Verdict

SCORE_DIGITS = 2


def proportional(marks: float, passed: int, total: int) -> float:
    """``marks`` scaled by the fraction of cases passed, rounded to 2 dp."""
    if total <= 0:
        return 0.0
    return round(float(marks) * passed / total, SCORE_DIGITS)


def all_or_nothing(marks: float, correct: bool) -> float:
    return float(marks) if correct else 0.0


@dataclass(frozen=True)
class McqScore:
    score: float
    verdict: Verdict


def score_mcq(key: McqKey, selected: Iterable[str], marks: float) -> McqScore:
    """Single choice: exactly the one correct option. Multi choice: the exact
    set earns full marks; with partial credit, a subset with no wrong pick
    earns ``marks × |picked correct| / |correct|`` and any wrong pick earns 0.
    """
    chosen = {str(option).strip() for option in selected if str(option).strip()}
    correct = {str(option).strip() for option in key.correct_options if str(option).strip()}
    if not chosen or not correct:
        return McqScore(0.0, Verdict.WRONG_ANSWER)
    if chosen == correct and (key.multi_select or len(chosen) == 1):
        return McqScore(float(marks), Verdict.ACCEPTED)
    if not (key.multi_select and key.partial_credit) or chosen - correct:
        return McqScore(0.0, Verdict.WRONG_ANSWER)
    score = round(float(marks) * len(chosen & correct) / len(correct), SCORE_DIGITS)
    return McqScore(score, Verdict.PARTIAL if score > 0 else Verdict.WRONG_ANSWER)
