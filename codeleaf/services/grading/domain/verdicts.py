"""Verdict classification: one case, then the whole submission."""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from codeleaf.contracts.assessment import Verdict
from codeleaf.contracts.execution import CaseResult, CaseStatus
from codeleaf.services.grading.domain.comparison import OutputComparator

_STATUS_VERDICTS: Mapping[CaseStatus, Verdict] = {
    CaseStatus.TIMEOUT: Verdict.TIME_LIMIT_EXCEEDED,
    CaseStatus.NOT_RUN: Verdict.TIME_LIMIT_EXCEEDED,   # the batch ran out of time before this case
    CaseStatus.RUNTIME_ERROR: Verdict.RUNTIME_ERROR,
    CaseStatus.COMPILE_ERROR: Verdict.COMPILATION_ERROR,
    CaseStatus.RESTRICTED: Verdict.RESTRICTED,
    CaseStatus.UNSUPPORTED: Verdict.RESTRICTED,         # the program needs something the sandbox lacks
    CaseStatus.UNAVAILABLE: Verdict.UNAVAILABLE,
}

# Exit codes / messages that mean "killed for running too long" when a runtime
# reports the run as completed with a failing exit code.
_TIMEOUT_EXIT_CODES = frozenset({124, 137})
_TIMEOUT_WORDS = ("time limit", "timed out", "timeout")

#: Verdicts that describe the whole submission, not one input; the first one
#: found (in this order) wins over the first failing case.
SUBMISSION_LEVEL_VERDICTS: tuple[Verdict, ...] = (
    Verdict.COMPILATION_ERROR,
    Verdict.RESTRICTED,
    Verdict.UNAVAILABLE,
)


class CaseVerdictPolicy:
    """Classifies one executed test case."""

    def __init__(self, comparator: OutputComparator) -> None:
        self._comparator = comparator

    def classify(self, result: CaseResult, expected_output: str) -> Verdict:
        if result.status is not CaseStatus.OK:
            return _STATUS_VERDICTS.get(result.status, Verdict.RUNTIME_ERROR)
        if result.exit_code != 0:
            return Verdict.TIME_LIMIT_EXCEEDED if _looks_like_timeout(result) else Verdict.RUNTIME_ERROR
        if self._comparator.matches(result.stdout, expected_output):
            return Verdict.ACCEPTED
        return Verdict.WRONG_ANSWER


class SubmissionVerdictPolicy:
    """Combines case verdicts into the submission's verdict.

    Precedence: ACCEPTED when every case passed; otherwise a
    submission-level verdict (compilation error, restricted, unavailable) if
    any case has one; otherwise the verdict of the first failing case.
    """

    def combine(self, case_verdicts: Sequence[Verdict]) -> Verdict:
        if all(v is Verdict.ACCEPTED for v in case_verdicts):
            return Verdict.ACCEPTED
        present = set(case_verdicts)
        for verdict in SUBMISSION_LEVEL_VERDICTS:
            if verdict in present:
                return verdict
        return next(v for v in case_verdicts if v is not Verdict.ACCEPTED)


def _looks_like_timeout(result: CaseResult) -> bool:
    if result.exit_code in _TIMEOUT_EXIT_CODES:
        return True
    text = result.stderr.lower()
    return any(word in text for word in _TIMEOUT_WORDS)
