"""Proctoring HTTP API (signed in).

POST /api/v1/proctoring/exams/{roomId}/participants/{studentId}/violations   the student reports a violation
GET  /api/v1/proctoring/exams/{roomId}/participants                          the mentor's per-student counts
GET  /api/v1/proctoring/exams/{roomId}/participants/{studentId}/evidence     screenshots of a student's violations (mentor)
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from codeleaf.common.http.deps import rate_limited
from codeleaf.common.http.schema import PageOut
from codeleaf.common.ratelimit import RateLimitGate
from codeleaf.common.security import Principal, require_user
from codeleaf.contracts.room_ids import normalize
from codeleaf.services.proctoring.api.schemas import EvidenceOut, LedgerOut, ReportOut, ViolationIn
from codeleaf.services.proctoring.application.evidence import EvidenceService
from codeleaf.services.proctoring.application.ledger import ProctoringLedgerService
from codeleaf.services.proctoring.application.reporting import ViolationReporter

REPORT_RULE = "proctoring.report"


def build_router(reporter: ViolationReporter, ledgers: ProctoringLedgerService, evidence: EvidenceService,
                 limiter: RateLimitGate) -> APIRouter:
    router = APIRouter(prefix="/api/v1/proctoring/exams/{room_id}/participants", tags=["proctoring"])

    @router.post("/{student_id}/violations", response_model=ReportOut,
                 dependencies=[Depends(rate_limited(limiter, REPORT_RULE))])
    def report_violation(room_id: str, student_id: str, body: ViolationIn,
                         principal: Principal = Depends(require_user)) -> ReportOut:
        return ReportOut.of(reporter.report(principal, normalize(room_id), student_id, body.type))

    @router.get("", response_model=PageOut[LedgerOut])
    def list_counts(room_id: str, cursor: str | None = None, limit: int | None = Query(default=None, ge=1),
                    principal: Principal = Depends(require_user)) -> PageOut[LedgerOut]:
        page = ledgers.list_for_mentor(principal, normalize(room_id), cursor=cursor, limit=limit)
        return PageOut[LedgerOut](items=[LedgerOut.of(item) for item in page.items], next_cursor=page.next_cursor)

    @router.get("/{student_id}/evidence", response_model=PageOut[EvidenceOut])
    def list_evidence(room_id: str, student_id: str,
                      principal: Principal = Depends(require_user)) -> PageOut[EvidenceOut]:
        found = evidence.list_for_mentor(principal, normalize(room_id), student_id)
        return PageOut[EvidenceOut](items=[EvidenceOut.of(ref) for ref in found], next_cursor=None)

    return router
