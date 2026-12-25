"""How long exam data is kept: a sliding window after last use."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta


@dataclass(frozen=True)
class RetentionPolicy:
    retention_seconds: int = 86400

    def expire_at(self, now: datetime, floor: datetime | None = None) -> datetime:
        """``max(now, floor) + retention``: a scheduled exam outlives its run by the window."""
        base = max(now, floor) if floor is not None else now
        return base + timedelta(seconds=self.retention_seconds)
