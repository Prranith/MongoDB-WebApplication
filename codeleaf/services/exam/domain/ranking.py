"""Leaderboard order: one ranking rule for every reader."""

from __future__ import annotations

import re
from dataclasses import dataclass

from codeleaf.services.exam.domain.participant import Participant

_DIGITS = re.compile(r"(\d+)")


@dataclass(frozen=True)
class RankedParticipant:
    rank: int
    participant: Participant

    @property
    def score(self) -> float:
        return self.participant.visible_score


class RankingPolicy:
    @staticmethod
    def rank(participants: list[Participant]) -> list[RankedParticipant]:
        """Higher score first; on equal scores whoever got there first (earliest
        last submission; none = last); then student id. Competition ranks: 1, 2, 2, 4."""
        ordered = sorted(participants, key=RankingPolicy._key)
        ranked: list[RankedParticipant] = []
        previous: float | None = None
        rank = 0
        for position, participant in enumerate(ordered, start=1):
            if participant.visible_score != previous:
                rank = position
                previous = participant.visible_score
            ranked.append(RankedParticipant(rank, participant))
        return ranked

    @staticmethod
    def _key(participant: Participant):
        last = participant.standing.last_submission_at if participant.counts_in_ranking else None
        return (-participant.visible_score, last.timestamp() if last else float("inf"), participant.student_id)

    @staticmethod
    def roll_key(participant: Participant):
        """Natural roll-number order: ``21A2`` before ``21A10``; missing rolls last."""
        roll = (participant.roll_no or "").strip().upper()
        if not roll:
            return [(2, 0, "")], participant.student_id
        parts = [p for p in _DIGITS.split(roll) if p]
        return [(0, int(p), "") if p.isdigit() else (1, 0, p) for p in parts], participant.student_id
