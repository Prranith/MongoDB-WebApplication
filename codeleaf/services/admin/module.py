"""Wires the admin console into the platform.

Provides: nothing to other services.
Optional: IdentityAdmin, AccountAdmin, ExamAdmin, ExamOperations, MeetingAdmin, JobsAdmin,
          MediaLibrary, PlatformControls — each resolved
per request; a missing one turns only its console section into 503.
Listens:  account, exam and meeting events, kept for the console's event stream; ``UserDeleted`` also erases
          the account's name and e-mail from the audit trail.
Always:   RequestLog, RateLimiter and InstanceMonitor from the platform.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta

from fastapi import APIRouter

from codeleaf.common.instances import InstanceMonitor
from codeleaf.common.kernel import ServiceContext, ServiceModule
from codeleaf.common.ratelimit import RateLimiter, RateRule
from codeleaf.common.telemetry import RequestLog
from codeleaf.contracts.events import UserDeleted
from codeleaf.contracts.exam import ExamAdmin, ExamOperations
from codeleaf.contracts.identity import AccountAdmin, IdentityAdmin
from codeleaf.contracts.jobs import JobsAdmin
from codeleaf.contracts.media import MediaLibrary
from codeleaf.contracts.meeting import MeetingAdmin
from codeleaf.contracts.platform import PlatformControls
from codeleaf.services.admin.api.accounts_router import build_accounts_router
from codeleaf.services.admin.api.auth_router import LOGIN_RULE, build_auth_router
from codeleaf.services.admin.api.exam_desk_router import build_exam_desk_router
from codeleaf.services.admin.api.guard import AdminCookie, AdminGuard
from codeleaf.services.admin.api.insight_router import build_insight_router
from codeleaf.services.admin.api.jobs_router import build_jobs_router
from codeleaf.services.admin.api.operations_router import build_operations_router
from codeleaf.services.admin.api.platform_router import build_platform_router
from codeleaf.services.admin.api.rooms_router import (
    build_exams_router,
    build_media_router,
    build_meetings_router,
)
from codeleaf.services.admin.api.users_router import build_users_router
from codeleaf.services.admin.application.accounts import AccountEditing
from codeleaf.services.admin.application.audit import Auditor
from codeleaf.services.admin.application.auth import AdminAuthService
from codeleaf.services.admin.application.collaborators import Collaborators
from codeleaf.services.admin.application.event_recorder import EventRecorder
from codeleaf.services.admin.application.events import EventStream
from codeleaf.services.admin.application.exam_desk import ExamDesk
from codeleaf.services.admin.application.exports import Exporter
from codeleaf.services.admin.application.jobs import JobAdministration
from codeleaf.services.admin.application.operations import InstanceReport, OverviewService, RateLimitAdministration
from codeleaf.services.admin.application.people import AccountNames
from codeleaf.services.admin.application.platform import PlatformAdministration
from codeleaf.services.admin.application.pulse import PulseBoard
from codeleaf.services.admin.application.requests import RequestExplorer
from codeleaf.services.admin.application.rooms import ExamAdministration, MediaViewer, MeetingAdministration
from codeleaf.services.admin.application.system import AuditTrail, SystemStatus
from codeleaf.services.admin.application.users import UserAdministration
from codeleaf.services.admin.config import AdminConfig
from codeleaf.services.admin.domain.model import SessionPolicy
from codeleaf.services.admin.infrastructure.accounts import EnvAccountDirectory
from codeleaf.services.admin.infrastructure.cluster_probe import MongoClusterProbe
from codeleaf.services.admin.infrastructure.event_store import MongoPlatformEventLog
from codeleaf.services.admin.infrastructure.mongo_store import (
    MongoAuditLog,
    MongoSessionStore,
    prepare_admin_sessions,
    prepare_audit_log,
)
from codeleaf.services.admin.infrastructure.password_hash import WerkzeugHashVerifier
from codeleaf.services.admin.infrastructure.probes import MongoDatabaseProbe, RuntimeInfo, VercelDeploymentInfo


@dataclass(frozen=True)
class _Console:
    """The objects the routers are built around."""

    auth: AdminAuthService
    guard: AdminGuard
    users: UserAdministration
    exams: ExamAdministration
    meetings: MeetingAdministration
    media: MediaViewer
    jobs: JobAdministration
    overview: OverviewService
    rate_limits: RateLimitAdministration
    requests: RequestExplorer
    status: SystemStatus
    audit: AuditTrail
    instances: InstanceReport
    platform: PlatformAdministration
    accounts: AccountEditing
    exam_desk: ExamDesk
    pulse: PulseBoard
    events: EventStream
    exports: Exporter


class Module(ServiceModule):
    name = "admin"
    optional = (IdentityAdmin, AccountAdmin, ExamAdmin, ExamOperations, MeetingAdmin, JobsAdmin, MediaLibrary,
                PlatformControls)

    def __init__(self) -> None:
        self._console: _Console | None = None

    def register(self, ctx: ServiceContext) -> None:
        config = AdminConfig.from_env(ctx.env)
        db = ctx.mongo.database(config.database)
        limiter = ctx.container.resolve(RateLimiter)
        request_log = ctx.container.resolve(RequestLog)
        process = ctx.container.resolve_optional(InstanceMonitor)
        collaborators = Collaborators.from_getters(ctx.container.lazy)
        audit_log, platform_events = MongoAuditLog(prepare_audit_log(db)), MongoPlatformEventLog(db)
        auditor = Auditor(audit_log, ctx.clock)
        EventRecorder(platform_events).listen(ctx.events)
        names = AccountNames(collaborators, ctx.clock)

        def erase_account(event: UserDeleted) -> None:
            names.forget(event.user_id)
            audit_log.forget_account(event.user_id, event.email)

        ctx.events.subscribe(UserDeleted, erase_account)
        exams = ExamAdministration(collaborators, auditor, names)
        requests = RequestExplorer(request_log, collaborators, names)
        events = EventStream(audit_log, platform_events, collaborators, names)

        auth = AdminAuthService(
            EnvAccountDirectory(config.email, config.password_hash, config.role), WerkzeugHashVerifier(),
            MongoSessionStore(prepare_admin_sessions(db)), auditor, ctx.clock,
            policy=SessionPolicy(ttl=timedelta(seconds=config.session_ttl_seconds)),
            csrf_secret=ctx.settings.secret_key)
        cookie = AdminCookie(secure=ctx.settings.cookie_secure, max_age=config.session_ttl_seconds)

        self._console = _Console(
            auth=auth,
            guard=AdminGuard(auth, cookie, auditor),
            users=UserAdministration(collaborators, request_log, auditor, ctx.clock),
            exams=exams,
            meetings=MeetingAdministration(collaborators, auditor, names),
            media=MediaViewer(collaborators),
            jobs=JobAdministration(collaborators, auditor, names),
            overview=OverviewService(collaborators, request_log, limiter, ctx.clock, process),
            rate_limits=RateLimitAdministration(limiter, request_log, auditor, ctx.clock),
            requests=requests,
            status=SystemStatus(MongoDatabaseProbe(ctx.mongo, ctx.clock),
                                VercelDeploymentInfo(config.deployment, ctx.clock),
                                config.integrations, collaborators, ctx.clock, RuntimeInfo()),
            audit=AuditTrail(auditor, collaborators),
            instances=InstanceReport(process, ctx.clock),
            platform=PlatformAdministration(collaborators, auditor),
            accounts=AccountEditing(collaborators, auditor),
            exam_desk=ExamDesk(collaborators, auditor, names),
            pulse=PulseBoard(collaborators, request_log, MongoClusterProbe(ctx.mongo, ctx.clock), ctx.clock, names,
                             process),
            events=events,
            exports=Exporter(collaborators, exams, events, requests, auditor, ctx.clock),
        )
        ctx.rate_limiter.define(LOGIN_RULE, RateRule(burst=6, every=50, description="Administrator sign-in attempts"))

    def routers(self, ctx: ServiceContext) -> list[APIRouter]:
        c = self._console
        return [
            build_auth_router(c.auth, c.guard, ctx.rate_limiter),
            build_platform_router(c.platform, c.guard),
            build_accounts_router(c.accounts, c.guard),
            build_users_router(c.users, c.guard),
            build_exams_router(c.exams, c.guard),
            build_exam_desk_router(c.exam_desk, c.guard),
            build_meetings_router(c.meetings, c.guard),
            build_media_router(c.media, c.guard),
            build_jobs_router(c.jobs, c.guard),
            build_insight_router(c.pulse, c.events, c.exports, c.guard),
            build_operations_router(c.overview, c.rate_limits, c.requests, c.status, c.audit, c.instances,
                                    c.guard),
        ]
