"""Wires the exam service into the platform.

Provides:  ExamDirectory, ExamAdmin, ExamOperations.
Requires:  RoomIdRegistry, Grader (used through its AnswerGrader and SandboxRunner roles), JobQueue,
           JobHandlerRegistry.
Optional:  MongoQueryEngine, SqlQueryEngine, CodeExecutor, ProctoringLedger, MediaScopes, MediaLibrary
           (resolved lazily; the exam degrades without them).
Publishes: ExamScheduled, ExamStarted, ExamEnded, ExamPurged, ParticipantReinstated,
           ExamEmailRequested (the mentor's manual email action; notification sends it).
Listens:   ViolationLimitReached (removes the student), UserDeleted (purges hosted exams, unlinks the account).
Jobs:      "exam.grade" (grading), "exam.run" (runs and expected outputs).
"""

from __future__ import annotations

from dataclasses import dataclass

from codeleaf.common.clock import Clock
from codeleaf.common.events import EventBus
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateLimiter, RateRule
from codeleaf.contracts.assessment import Grader
from codeleaf.contracts.events import UserDeleted, ViolationLimitReached
from codeleaf.contracts.exam import ExamAdmin, ExamDirectory, ExamOperations
from codeleaf.contracts.execution import CodeExecutor
from codeleaf.contracts.jobs import JobHandlerRegistry, JobQueue
from codeleaf.contracts.media import MediaLibrary, MediaScopes
from codeleaf.contracts.proctoring import ProctoringLedger
from codeleaf.contracts.query_engines import MongoQueryEngine, SqlQueryEngine
from codeleaf.contracts.room_ids import RoomIdRegistry, RoomKind
from codeleaf.services.exam.api.exams_router import RULE_EMAIL, build_exams_router
from codeleaf.services.exam.api.paper_router import build_paper_router
from codeleaf.services.exam.api.participants_router import build_participants_router
from codeleaf.services.exam.api.results_router import build_results_router, build_webhook_router
from codeleaf.services.exam.api.work_router import RULE_QUERY, RULE_RUN, RULE_SUBMIT, build_work_router
from codeleaf.services.exam.application.access import ExamAccess
from codeleaf.services.exam.application.admin import AdminPaperInspector, ExamAdminAdapter
from codeleaf.services.exam.application.answer_keys import AnswerKeyFreezer, AnswerKeys
from codeleaf.services.exam.application.authoring import ExamAuthoring
from codeleaf.services.exam.application.catalog import HostedExams
from codeleaf.services.exam.application.dataset_queries import DatasetQueries
from codeleaf.services.exam.application.datasets import DatasetService
from codeleaf.services.exam.application.directory import ExamDirectoryAdapter
from codeleaf.services.exam.application.email_requests import ExamEmailRequests
from codeleaf.services.exam.application.grading import GradingJob
from codeleaf.services.exam.application.grading_map import GradableQuestionMapper
from codeleaf.services.exam.application.lifecycle import ExamLifecycle
from codeleaf.services.exam.application.moderation import Moderation
from codeleaf.services.exam.application.operator_desk import ExamOperatorDesk
from codeleaf.services.exam.application.paper_editing import PaperEditor
from codeleaf.services.exam.application.participation import Participation
from codeleaf.services.exam.application.ports import TimerScheduler
from codeleaf.services.exam.application.queries import ExamQueries, MediaResolver
from codeleaf.services.exam.application.query_runtime import (
    DatasetLoader,
    MongoQueryAdapter,
    QueryEngines,
    SqlQueryAdapter,
)
from codeleaf.services.exam.application.registrations import ExamMediaPolicy, ExamRoomDirectory
from codeleaf.services.exam.application.removal import ExamRemoval
from codeleaf.services.exam.application.results import (
    ArchiveLinks,
    ArchiveSources,
    ExamArchive,
    Leaderboard,
    Standings,
)
from codeleaf.services.exam.application.retention import RetentionKeeper
from codeleaf.services.exam.application.roster import ParticipantListing
from codeleaf.services.exam.application.run_jobs import RunJobHandler
from codeleaf.services.exam.application.runs import RUN_JOB, Runs
from codeleaf.services.exam.application.services import ExamServices
from codeleaf.services.exam.application.settlement import ChoiceSettlement
from codeleaf.services.exam.application.stores import ExamStores
from codeleaf.services.exam.application.submissions import GRADE_JOB, Submissions
from codeleaf.services.exam.application.timer import ExamTimer, TimerWebhook
from codeleaf.services.exam.application.violations import LedgerViolationCounter
from codeleaf.services.exam.application.warmup import LiveExamWarmup
from codeleaf.services.exam.config import ExamConfig
from codeleaf.services.exam.domain.retention import RetentionPolicy
from codeleaf.services.exam.infrastructure.mongo_stores import build_mongo_stores
from codeleaf.services.exam.infrastructure.qstash import (
    NullTimerScheduler,
    QStashTimerScheduler,
    UpstashSignatureVerifier,
)


class Module(ServiceModule):
    name = "exam"
    provides = (ExamDirectory, ExamAdmin, ExamOperations)
    requires = (RoomIdRegistry, Grader, JobQueue, JobHandlerRegistry)
    optional = (MongoQueryEngine, SqlQueryEngine, CodeExecutor, ProctoringLedger, MediaScopes, MediaLibrary)

    def __init__(self) -> None:
        self._services: ExamServices | None = None
        self._directory: ExamDirectoryAdapter | None = None
        self._stores: ExamStores | None = None

    def register(self, ctx: ServiceContext) -> None:
        """Composition root: each use case receives only the store roles (ports) it uses."""
        config = ExamConfig.from_env(ctx.env)
        stores = self._stores = build_mongo_stores(ctx.mongo.database(config.database))
        core = _Core.build(ctx, config, stores)
        self._services = _build_services(ctx, config, stores, core)
        self._directory = ExamDirectoryAdapter(stores.exams, stores.participants, core.lifecycle, core.standings,
                                               core.violations)
        ctx.container.provide(ExamDirectory, self._directory)
        ctx.container.provide(ExamAdmin, ExamAdminAdapter(
            stores.exams, stores.catalog, stores.roster, stores.accounts, core.lifecycle, core.removal,
            AdminPaperInspector(stores.exams, stores.datasets, stores.answer_keys),
            violations=core.violations, submissions=stores.submissions))
        ctx.container.provide(ExamOperations, ExamOperatorDesk(
            core.access, core.lifecycle, self._services.authoring, self._services.moderation, stores.roster,
            stores.submissions, core.standings, core.violations))
        _define_rate_rules(ctx.rate_limiter)

    def routers(self, ctx: ServiceContext):
        services = self._services
        return [build_exams_router(services, ctx.rate_limiter), build_paper_router(services),
                build_participants_router(services),
                build_work_router(services, ctx.rate_limiter), build_results_router(services),
                build_webhook_router(services)]

    def start(self, ctx: ServiceContext) -> None:
        services, container = self._services, ctx.container
        container.resolve(RoomIdRegistry).register_directory(RoomKind.EXAM, ExamRoomDirectory(self._stores.exams))
        scopes = container.resolve_optional(MediaScopes)
        if scopes is not None:
            scopes.register("exam", ExamMediaPolicy(self._directory))
        handlers = container.resolve(JobHandlerRegistry)
        handlers.register(GRADE_JOB, services.grading.grade)
        handlers.register(RUN_JOB, services.run_jobs.handle)
        ctx.events.subscribe(ViolationLimitReached, services.moderation.on_violation_limit)
        ctx.events.subscribe(UserDeleted, lambda event: services.removal.on_user_deleted(event.user_id))


@dataclass(frozen=True)
class _Core:
    """Collaborators several use cases share; built once per registration."""

    clock: Clock
    events: EventBus
    violations: LedgerViolationCounter
    media: MediaResolver
    retention: RetentionKeeper
    timer: ExamTimer
    settlement: ChoiceSettlement
    lifecycle: ExamLifecycle
    access: ExamAccess
    loader: DatasetLoader
    engines: QueryEngines
    freezer: AnswerKeyFreezer
    removal: ExamRemoval
    standings: Standings

    @classmethod
    def build(cls, ctx: ServiceContext, config: ExamConfig, stores: ExamStores) -> _Core:
        container, clock, events = ctx.container, ctx.clock, ctx.events
        retention = RetentionKeeper(stores.room_data, RetentionPolicy(config.retention_seconds), clock,
                                    touch_interval_seconds=config.retention_touch_seconds)
        timer = ExamTimer(stores.timers, _scheduler(ctx, config), clock)
        loader = DatasetLoader(stores.datasets)
        settlement = ChoiceSettlement(stores.submissions, stores.standings, stores.settlements,
                                      container.resolve(Grader), GradableQuestionMapper(stores.answer_keys, loader),
                                      clock)
        lifecycle = ExamLifecycle(stores.exams, stores.transitions, clock, events, timer, retention, settlement)
        access = ExamAccess(lifecycle, stores.participants)
        engines = QueryEngines([MongoQueryAdapter(container.lazy(MongoQueryEngine)),
                                SqlQueryAdapter(container.lazy(SqlQueryEngine))])
        return cls(
            clock=clock, events=events,
            violations=LedgerViolationCounter(container.lazy(ProctoringLedger)),
            media=MediaResolver(container.lazy(MediaLibrary)),
            retention=retention, timer=timer, settlement=settlement, lifecycle=lifecycle, access=access,
            loader=loader, engines=engines,
            freezer=AnswerKeyFreezer(stores.answer_keys, loader, engines, clock, retention),
            removal=ExamRemoval(access, stores.room_data, stores.catalog, stores.accounts, retention, events),
            standings=Standings(stores.roster, stores.submissions, clock,
                                ttl_seconds=config.leaderboard_cache_seconds),
        )


def _build_services(ctx: ServiceContext, config: ExamConfig, stores: ExamStores, core: _Core) -> ExamServices:
    """Every use case, each given only the store roles and collaborators it uses."""
    container, clock, access, retention = ctx.container, core.clock, core.access, core.retention
    grader, jobs = container.resolve(Grader), container.resolve(JobQueue)
    archive_sources = ArchiveSources(stores.roster, stores.submissions, stores.datasets, stores.answer_keys)
    return ExamServices(
        access=access, lifecycle=core.lifecycle,
        authoring=ExamAuthoring(stores.editor, access, container.resolve(RoomIdRegistry), core.timer, retention,
                                clock, core.events),
        paper=PaperEditor(stores.editor, stores.answer_keys, access, core.freezer, clock, core.media),
        removal=core.removal,
        queries=ExamQueries(access, stores.answer_keys, core.media, clock,
                            LiveExamWarmup(container.lazy(CodeExecutor))),
        hosted=HostedExams(stores.catalog, core.lifecycle, clock),
        participation=Participation(stores.participants, stores.participant_writes, stores.seats, access, clock,
                                    retention, core.settlement, capacity=config.max_students),
        roster=ParticipantListing(access, stores.roster, core.violations),
        moderation=Moderation(stores.participants, stores.participant_writes, stores.submissions, access, clock,
                              core.events, core.settlement),
        datasets=DatasetService(stores.datasets, stores.dataset_links, access, clock, retention),
        answer_keys=AnswerKeys(stores.answer_keys, access, core.freezer),
        dataset_queries=DatasetQueries(access, core.loader, core.engines),
        submissions=Submissions(stores.submissions, access, jobs, clock, retention,
                                wait_seconds=config.job_wait_seconds),
        runs=Runs(access, jobs, container.lazy(CodeExecutor), wait_seconds=config.job_wait_seconds,
                  warmup_seconds=config.warmup_timeout_seconds),
        leaderboard=Leaderboard(access, core.standings, core.violations),
        archive=ExamArchive(archive_sources, access, core.standings, core.media,
                            ArchiveLinks(ctx.settings.secret_key, clock), clock),
        emails=ExamEmailRequests(access, core.events, clock),
        grading=GradingJob(stores.exams, stores.participants, stores.standings, stores.submissions,
                           stores.reveals, grader, GradableQuestionMapper(stores.answer_keys, core.loader), clock,
                           retention),
        run_jobs=RunJobHandler(stores.exams, grader),
        timer_webhook=TimerWebhook(stores.exams, core.timer, core.lifecycle.current, clock),
        signature_verifier=UpstashSignatureVerifier(
            (config.qstash_current_signing_key, config.qstash_next_signing_key), clock),
    )


def _define_rate_rules(limiter: RateLimiter) -> None:
    limiter.define(RULE_RUN, RateRule(burst=6, every=5, description="Exam code runs and dry runs"))
    limiter.define(RULE_QUERY, RateRule(burst=8, every=4, description="Exam dataset queries"))
    limiter.define(RULE_EMAIL, RateRule(burst=3, every=60, description="Manual exam emails per mentor"))
    limiter.define(RULE_SUBMIT, RateRule(burst=3, every=10, description="Graded exam submissions"))


def _scheduler(ctx: ServiceContext, config: ExamConfig) -> TimerScheduler:
    """QStash when configured and the app has a public https URL; otherwise reads end exams."""
    base = ctx.settings.public_base_url
    if config.qstash_token and base.startswith("https://"):
        return QStashTimerScheduler(token=config.qstash_token, qstash_url=config.qstash_url, public_base_url=base)
    return NullTimerScheduler()
