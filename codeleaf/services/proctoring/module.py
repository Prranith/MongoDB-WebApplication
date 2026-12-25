"""Wires the proctoring service into the platform.

Provides:  ProctoringLedger.
Requires:  ExamDirectory.
Publishes: ViolationLimitReached.
Listens:   ExamPurged (delete the room's ledgers), ParticipantReinstated (re-arm limits; counts stay).
"""

from __future__ import annotations

from datetime import timedelta

from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateRule
from codeleaf.contracts.events import ExamPurged, ParticipantReinstated
from codeleaf.contracts.exam import ExamDirectory
from codeleaf.contracts.proctoring import ProctoringLedger
from codeleaf.services.proctoring.api.router import REPORT_RULE, build_router
from codeleaf.services.proctoring.application.ledger import ProctoringLedgerService
from codeleaf.services.proctoring.application.reporting import ViolationReporter
from codeleaf.services.proctoring.config import ProctoringConfig
from codeleaf.services.proctoring.infrastructure.mongo_ledgers import MongoLedgerStore


class Module(ServiceModule):
    name = "proctoring"
    provides = (ProctoringLedger,)
    requires = (ExamDirectory,)

    def __init__(self) -> None:
        self._reporter: ViolationReporter | None = None
        self._ledgers: ProctoringLedgerService | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = ProctoringConfig.from_env(ctx.env)
        exams = ctx.container.resolve(ExamDirectory)
        store = MongoLedgerStore(ctx.mongo.database(config.database),
                                 retention=timedelta(days=config.retention_days))
        self._reporter = ViolationReporter(exams, store, ctx.events, ctx.clock,
                                           duplicate_window_seconds=config.duplicate_window_seconds)
        self._ledgers = ProctoringLedgerService(exams, store)
        ctx.container.provide(ProctoringLedger, self._ledgers)
        ctx.rate_limiter.define(REPORT_RULE, RateRule(burst=30, every=2, description="Proctoring violation reports"))

    def routers(self, ctx: ServiceContext):
        return [build_router(self._reporter, self._ledgers, ctx.rate_limiter)]

    def start(self, ctx: ServiceContext) -> None:
        ctx.events.subscribe(ExamPurged, self._ledgers.on_exam_purged)
        ctx.events.subscribe(ParticipantReinstated, self._ledgers.on_participant_reinstated)
