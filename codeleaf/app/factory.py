"""Builds the platform and the ASGI application from the enabled services.

``CODELEAF_SERVICES`` (comma-separated) selects the services; when unset all
of :data:`DEFAULT_SERVICES` run. Removing a feature means removing its name:
no other code changes. Start-up fails fast, naming the service, if an enabled
service requires an interface no enabled service provides.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from codeleaf import __version__
from codeleaf.app.placement import PLATFORM_DB, database_routes
from codeleaf.common.clock import Clock, SystemClock
from codeleaf.common.config import AppSettings, Env
from codeleaf.common.events import EventBus, InProcessEventBus
from codeleaf.common.http.edge_cache import EdgeCacheMiddleware
from codeleaf.common.http.errors import install_error_handlers
from codeleaf.common.http.idempotency import IdempotencyMiddleware, MongoIdempotencyStore
from codeleaf.common.http.middleware import (
    CorrelationMiddleware,
    OriginGuardMiddleware,
    RequestTelemetryMiddleware,
    SameOriginOrAllowList,
)
from codeleaf.common.http.request_gate import RequestGate, RequestGateMiddleware
from codeleaf.common.instances import InstanceMonitor, ProcessProbe
from codeleaf.common.kernel import Container, ModuleLoader, ServiceContext, ServiceModule
from codeleaf.common.live_settings import LiveSettings
from codeleaf.common.load import LoadMonitor
from codeleaf.common.logging import configure_logging, get_logger
from codeleaf.common.persistence.mongo import MongoProvider, Outage
from codeleaf.common.ratelimit import MongoBucketStore, RateLimiter
from codeleaf.common.security import PrincipalResolver
from codeleaf.common.telemetry import FanOutRecorder, RequestLog
from codeleaf.common.traffic import RequestTraffic

log = get_logger(__name__)

#: Request telemetry records the v1 API only. A classic ``/api/...`` request is
#: recorded through the v1 call(s) it makes, with the signed-in user and the
#: real route, so it is never counted twice.
TRACKED_PREFIX = "/api/v1/"
#: Request paths kept out of request telemetry: the admin console's own polling is not user load.
UNTRACKED_PREFIXES = ("/api/v1/admin/",)

#: What open pages ask again every few seconds. Successful calls are kept an hour in the request log, not a week.
ROUTINE_CALLS = frozenset({
    "GET /api/v1/exams/{exam_id}/status", "GET /api/v1/exams/{exam_id}/leaderboard",
    "GET /api/v1/exams/{exam_id}/participants", "GET /api/v1/proctoring/exams/{room_id}/participants",
    "GET /api/v1/meetings/{room_id}", "GET /api/v1/meetings/{room_id}/peers",
    "GET /api/v1/meetings/{room_id}/events", "GET /api/v1/jobs/{job_id}", "GET /api/v1/platform/status",
    "GET /api/v1/health", "POST /api/v1/analytics/heartbeats"})

#: Rate-limit rules that follow the load: the ones guarding work that takes execution capacity.
#: Every other rule (sign-in, sign-up, codes, passwords, e-mails, exam monitoring...) stays exactly as declared.
ADAPTIVE_RULES = frozenset({"execution.run", "playground.query", "exam.run", "exam.query", "exam.submit",
                            "assistant.review", "assistant.turn"})

#: Rules that only protect capacity: when the platform cluster fails, callers go on without them. The others guard
#: accounts and mailboxes (sign-in, sign-up, codes, passwords, e-mails) and refuse until attempts can be counted.
CAPACITY_RULES = ADAPTIVE_RULES | {"analytics.write", "execution.warmup", "jobs.poll", "media.upload", "meeting.create",
                                   "meeting.event", "proctoring.report", "room_ids.lookup", "room_ids.reserve"}

#: Every service, in no particular order (the loader sorts by dependency).
DEFAULT_SERVICES: tuple[str, ...] = (
    "identity",
    "notification",
    "room_registry",
    "jobs",
    "execution",
    "datasets",
    "mongo_playground",
    "sql_playground",
    "grading",
    "exam",
    "proctoring",
    "media",
    "meeting",
    "assistant",
    "analytics",
    "platform_controls",
    "admin",
    "classic_api",
    "web",
)


@dataclass
class Platform:
    """Everything the services share, plus the loaded modules."""

    settings: AppSettings
    context: ServiceContext
    modules: list[ServiceModule]
    request_log: RequestLog
    instances: InstanceMonitor
    outage: Outage

    @property
    def container(self) -> Container:
        return self.context.container


def create_platform(settings: AppSettings | None = None, *, services: Sequence[str] | None = None,
                    env: Env | None = None, mongo: MongoProvider | None = None,
                    events: EventBus | None = None, clock: Clock | None = None,
                    extra_modules: Sequence[ServiceModule] = ()) -> Platform:
    env = env or Env()
    settings = settings or AppSettings.from_env(env)
    configure_logging(level=settings.log_level, json_logs=settings.json_logs)
    clock = clock or SystemClock()
    mongo = mongo or MongoProvider(settings.mongo_uri, routes=database_routes(env))
    platform_db = mongo.database(PLATFORM_DB)
    outage = Outage(clock)   # shared by everything on the platform cluster, so one request finds it down, not all

    limiter = RateLimiter(
        MongoBucketStore(platform_db["rate_buckets"], clock, outage=outage),
        LiveSettings(platform_db["live_settings"], "rate_limits", clock=clock, outage=outage),
        enabled=settings.rate_limits_enabled,
        clock=clock,
        load=LoadMonitor(clock),
        adaptive_rules=ADAPTIVE_RULES,
        capacity_rules=CAPACITY_RULES,
        outage=outage,
    )
    container = Container()
    context = ServiceContext(settings=settings, env=env, container=container, events=events or InProcessEventBus(),
                             clock=clock, mongo=mongo, rate_limiter=limiter)
    container.provide(RateLimiter, limiter)
    request_log = RequestLog(platform_db["request_log"], clock, routine=ROUTINE_CALLS, outage=outage)
    container.provide(RequestLog, request_log)
    instances = InstanceMonitor(platform_db["instances"], clock, region=env.str("VERCEL_REGION"), outage=outage,
                                probe=ProcessProbe(clock, memory_limit_mb=env.int(
                                    "AWS_LAMBDA_FUNCTION_MEMORY_SIZE", default=0, minimum=0)))
    container.provide(InstanceMonitor, instances)

    names = services if services is not None else (settings.enabled_services or DEFAULT_SERVICES)
    modules = ModuleLoader().load(names, extra=extra_modules)
    for module in modules:
        module.register(context)
    # After the services, so a cold instance reads the job queue (observed by "jobs") before the traffic.
    limiter.observe(RequestTraffic(platform_db["request_log"], clock))
    log.info("services_registered", services=[m.name for m in modules])
    return Platform(settings=settings, context=context, modules=modules, request_log=request_log,
                    instances=instances, outage=outage)


def create_app(settings: AppSettings | None = None, *, services: Sequence[str] | None = None,
               platform: Platform | None = None, **platform_kwargs) -> FastAPI:
    platform = platform or create_platform(settings, services=services, **platform_kwargs)
    settings = platform.settings
    ctx = platform.context

    app = FastAPI(
        title="CodeLeaf API",
        version=__version__,
        docs_url="/api/docs" if not settings.is_production else None,
        openapi_url="/api/openapi.json",
        redoc_url=None,
    )
    app.state.platform = platform
    app.state.session_cookie_name = settings.session_cookie_name
    app.state.principal_resolver = ctx.container.resolve_optional(PrincipalResolver)
    install_error_handlers(app)

    @app.get("/api/v1/health", tags=["platform"])
    def health() -> dict:
        return {"status": "ok", "version": __version__, "services": [m.name for m in platform.modules],
                "database": "memory" if ctx.mongo.is_memory else ("ok" if ctx.mongo.ping() else "unreachable")}

    # Routers are mounted in dependency order; "web" (the SPA catch-all) is last.
    for module in sorted(platform.modules, key=lambda m: m.name == "web"):
        for router in module.routers(ctx):
            app.include_router(router)

    # Middleware: the last added runs first (outermost). Order, outermost first:
    # CORS -> correlation -> origin guard -> telemetry -> request gate -> idempotency -> edge cache -> routes.
    app.add_middleware(EdgeCacheMiddleware, rules=[rule for module in platform.modules for rule in module.edge_cache()])
    app.add_middleware(IdempotencyMiddleware,
                       store=MongoIdempotencyStore(ctx.mongo.database(PLATFORM_DB)["idempotency_keys"], ctx.clock,
                                                   outage=platform.outage),
                       session_cookie=settings.session_cookie_name, outage=platform.outage)
    gate = ctx.container.resolve_optional(RequestGate)
    if gate is not None:   # platform controls: paused features and maintenance answer before any route
        app.add_middleware(RequestGateMiddleware, gate=gate)
    app.add_middleware(RequestTelemetryMiddleware, recorder=FanOutRecorder(platform.request_log, platform.instances),
                       untracked_prefixes=UNTRACKED_PREFIXES, tracked_prefix=TRACKED_PREFIX)
    app.add_middleware(OriginGuardMiddleware, policy=SameOriginOrAllowList(
        settings.cors_origins, trust_forwarded=settings.is_production))
    app.add_middleware(CorrelationMiddleware, trust_forwarded=settings.is_production)
    if settings.cors_origins:
        app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_credentials=True,
                           allow_methods=["*"], allow_headers=["*"], expose_headers=["X-Correlation-ID"])

    for module in platform.modules:
        module.start(ctx)
    return app
