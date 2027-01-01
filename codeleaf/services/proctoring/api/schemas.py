from __future__ import annotations

from codeleaf.common.clock import iso
from codeleaf.common.http.schema import ApiModel
from codeleaf.contracts.media import MediaRef
from codeleaf.services.proctoring.domain.model import Ledger, ReportOutcome, ViolationType


class ViolationIn(ApiModel):
    type: ViolationType


class LimitsOut(ApiModel):
    fullscreen_exits: int
    copy_paste_attempts: int


class ReportOut(ApiModel):
    counted: bool
    fullscreen_exits: int
    copy_paste_attempts: int
    strict: dict[str, int]
    last_flagged_at: str | None
    blocked: bool
    blocked_reason: str
    limits: LimitsOut

    @classmethod
    def of(cls, outcome: ReportOutcome) -> "ReportOut":
        ledger, limits = outcome.ledger, outcome.assessment.limits
        return cls(counted=outcome.counted,
                   fullscreen_exits=ledger.count(ViolationType.FULLSCREEN_EXIT),
                   copy_paste_attempts=ledger.count(ViolationType.COPY_PASTE),
                   strict=ledger.strict_counts(),
                   last_flagged_at=iso(ledger.last_flagged_at), blocked=outcome.blocked,
                   blocked_reason=outcome.blocked_reason,
                   limits=LimitsOut(fullscreen_exits=limits[ViolationType.FULLSCREEN_EXIT],
                                    copy_paste_attempts=limits[ViolationType.COPY_PASTE]))


class LedgerOut(ApiModel):
    student_id: str
    fullscreen_exits: int
    copy_paste_attempts: int
    strict: dict[str, int]
    last_flagged_at: str | None

    @classmethod
    def of(cls, ledger: Ledger) -> "LedgerOut":
        return cls(student_id=ledger.student_id,
                   fullscreen_exits=ledger.count(ViolationType.FULLSCREEN_EXIT),
                   copy_paste_attempts=ledger.count(ViolationType.COPY_PASTE),
                   strict=ledger.strict_counts(),
                   last_flagged_at=iso(ledger.last_flagged_at))


class EvidenceOut(ApiModel):
    id: str
    url: str
    name: str
    created_at: str | None

    @classmethod
    def of(cls, ref: MediaRef) -> "EvidenceOut":
        return cls(id=ref.id, url=ref.url, name=ref.name, created_at=iso(ref.created_at))
