# CodeLeaf architecture

CodeLeaf is one deployable application made of independent, pluggable
services. Each feature is a service with its own data, its own API and its own
tests. Services talk to each other only through published contracts, so any
service can be removed, replaced or later split into its own process without
touching the others.

For the high-level and low-level design (system context, service map and
dependency graph, events, request lifecycle and sequence diagrams, kernel and
service class diagrams, state machines, pattern catalogue, checklists) read
[design.md](design.md).

```
codeleaf/
  app/            Composition root: picks the enabled services, builds the ASGI app
  common/         Platform kernel (no business logic)
  contracts/      Interfaces, DTOs and domain events shared between services
  services/       One package per feature
web/              Original browser application (classic scripts), served as-is
docs/             This guide, the design document (design.md), API guidelines
runtimes/         Sandbox runtime artifacts (CPython/Clang WASM, TeaVM)
scripts/          Build-time scripts (runtime precompilation)
api/index.py      Vercel entry point of the single-function deployment
deploy/           One folder per Vercel project of the split deployment
```

## Services

| Service            | Owns                                                        | Provides (contracts)                             |
|--------------------|-------------------------------------------------------------|--------------------------------------------------|
| `identity`         | accounts, sessions, sign-up/verification, password reset, profiles | `PrincipalResolver`, `UserDirectory`, `IdentityAdmin`, `AccountAdmin` |
| `notification`     | email transport and templates, exam emails                  | `Mailer`                                         |
| `room_registry`    | the shared 11-digit room-number space and reservations      | `RoomIdRegistry`                                 |
| `jobs`             | durable lease-based job queue, live queue settings          | `JobQueue`, `JobHandlerRegistry`, `JobsAdmin`    |
| `execution`        | sandboxed code runtimes, playground code runs, health probe | `CodeExecutor`                                   |
| `datasets`         | bundled practice datasets                                   | `DatasetCatalog`                                 |
| `mongo_playground` | mongo-shell query parsing/execution, schema, snippets       | `MongoQueryEngine`                               |
| `sql_playground`   | SQL validation, MySQL dialect, SQLite execution             | `SqlQueryEngine`                                 |
| `grading`          | judging answers (MCQ, coding, mongo, SQL)                   | `Grader`                                         |
| `exam`             | rooms, paper, participants, lifecycle, timer, leaderboard, results | `ExamDirectory`, `ExamAdmin`, `ExamOperations` |
| `proctoring`       | violation counting and limits                               | `ProctoringLedger`                               |
| `media`            | uploaded images, chunked uploads, scoped access             | `MediaScopes`, `MediaLibrary`                    |
| `meeting`          | meeting rooms, host election, chat/reaction events          | `MeetingAdmin`                                   |
| `assistant`        | coding assistant: conversation turns with proposed edits, code review, provider fallback | —                                                |
| `analytics`        | anonymous usage counters                                    | —                                                |
| `platform_controls` | feature switches, maintenance mode, the announcement; enforced for every request | `PlatformControls`, `RequestGate` |
| `admin`            | operations console (admin identity, audit, event stream, exports, live settings) | —                           |
| `web`              | serving the browser app and content pages                   | —                                                |

`CODELEAF_SERVICES=identity,exam,...` selects services (default: all).
Start-up fails, naming the service, if a *required* contract has no provider.
*Optional* contracts are resolved lazily and the service degrades without them.

## Inside a service

```
services/<name>/
  module.py          Module(ServiceModule): wiring only — build objects, bind contracts,
                     define rate limits, mount routers, subscribe to events
  config.py          @dataclass(frozen=True) settings parsed from Env once
  domain/            Entities, value objects, policies, domain errors. Pure Python, no I/O.
  application/
    ports.py         Interfaces (Protocols) for everything that does I/O
    service.py       Use cases. Depend on ports and contracts only.
  infrastructure/    Adapters implementing the ports (Mongo repositories, HTTP clients)
  api/
    schemas.py       Request/response models (ApiModel → camelCase JSON)
    router.py        build_router(service, ...) -> APIRouter. Thin: parse, call, map.
                     A larger API composes small route-group builders
                     (`_add_lifecycle_routes(router, ...)`), each given only the
                     use cases its routes call.
  tests/             test_*.py using codeleaf.app.testing.Harness
```

Dependency direction: `api → application → domain`; `infrastructure →
application` (it implements the ports). Domain imports nothing from the other
layers. A service never imports another service: only `codeleaf.common` and
`codeleaf.contracts`.

`services/analytics` is the reference implementation of this layout.

## Design rules

* **Single responsibility.** A use-case class does one area of work; a router
  only translates HTTP to a use-case call. No god modules. Aim for files under
  ~400 lines.
* **Open/closed via registries and strategies.** New languages, question
  types, AI providers, email transports and job kinds are added by registering
  a new strategy, not by editing an `if/elif` chain. Wire protocols dispatch
  each message kind to its own handler through a table (the Java runner's
  reply parser, `BatchSession._HANDLERS`), so a new kind is one handler and
  one entry.
* **Liskov.** Every adapter honours its port completely (e.g. the memory and
  Mongo stores behave identically under the same tests).
* **Interface segregation.** Contracts are small and role-specific
  (`ExamDirectory` for readers, `ExamAdmin` for operators).
* **Dependency inversion.** Use cases receive ports/contracts through their
  constructor. `module.py` is the only place that chooses implementations.
* **No module-level mutable state.** No singletons, no globals, no
  `sys.path` edits. State lives in objects created by `module.py`. (The
  Vercel entry point `api/index.py` is the one exception: it puts the
  repository root on the path before importing `codeleaf`.)
* **Time and randomness are injected** (`ctx.clock`, id helpers) so rules are testable.
* **Each service owns its database** (`ctx.mongo.database("codeleaf_<service>")`)
  and its collections. Nobody reads another service's collections.
* **Errors** are `codeleaf.common.errors.AppError` subclasses raised from the
  domain/application; the platform maps them to HTTP. Never return error dicts.
* **Configuration** comes only from the environment through `config.py`. No
  secrets in code, no hard-coded production URLs.

## Collaboration patterns

* **Synchronous queries** go through contracts resolved from the container.
* **Facts** are published as domain events (`codeleaf.contracts.events`) on
  `ctx.events`; other services subscribe in `start()`. Delivery is in-process
  and best-effort; subscribers must be idempotent.
* **Long work** is submitted to `JobQueue` with a handler registered under a
  `kind` such as `exam.grade`. The client gets the result inline or a job to poll.
  A running job's lease (and serial-key lock) is renewed in the background
  while its handler works, so only a worker that has died loses its job.
* **Safety policies** run before untrusted input executes: the MongoDB
  playground passes each parsed query through a `PolicyChain` (no server-side
  JavaScript operators, no regular expressions that backtrack catastrophically).
* **Plugin registries**: owners register into generic services at start-up
  (exam and meeting each register a `RoomDirectory` with the room registry,
  exam registers a `MediaAccessPolicy` for the `exam` media scope, and exam
  and execution register their job handlers with `JobHandlerRegistry`).

## Platform facilities (`codeleaf.common`)

| Module                 | Use it for                                                              |
|------------------------|-------------------------------------------------------------------------|
| `config.Env`           | typed env parsing in `config.py`                                        |
| `errors`               | `NotFound`, `Forbidden`, `Conflict`, `ValidationFailed`, `RateLimited`… |
| `kernel`               | `ServiceModule`, `ServiceContext`, `Container`, `ModuleLoader`          |
| `events`               | `DomainEvent`, `EventBus`                                               |
| `persistence.mongo`    | `MongoProvider`, `ensure_index`, `ensure_ttl_index`, `LazyIndexes`, `unacknowledged` |
| `ratelimit`            | `RateLimiter.define(name, RateRule(...))` in `register`; routers take `RateLimitGate` |
| `load`                 | `LoadMonitor`, `LoadPolicy`, `LoadSource`: how busy the platform is, for the limits that follow it |
| `traffic`              | `RequestTraffic`: the request log as a `LoadSource`                     |
| `http.deps`            | `Depends(rate_limited(limiter, "rule"))`                                |
| `http.envelope`        | `error_body`, `internal_error_body`, `send_json` (the one error envelope) |
| `http.schema`          | `ApiModel`, `PageOut`                                                   |
| `http.streaming`       | `await respond(request, work)` — JSON or NDJSON progress                |
| `progress`             | `progress.report(...)` / `progress.span(...)` from deep code            |
| `security`             | `Depends(require_user)`, `current_principal`, `caller_subject`          |
| `cache.TTLCache`       | short-lived read caches with single-flight loading                      |
| `live_settings`        | operator-editable settings shared by all instances                      |
| `pagination`           | cursor encode/decode, limit clamping, `trim_overfetch` (limit + 1 pages)|
| `request_stats`        | request timelines and failure groupings for the operations console      |
| `instances`            | per-instance process stats and warm-instance heartbeats                 |
| `http.request_gate`    | `RequestGate`: refuse a request before any route runs (platform switches) |
| `clock`                | `Clock`, `FrozenClock` (tests), `as_utc` (naive stored times read as UTC) |

The test `Harness` (the real app with chosen services, in-memory Mongo, fakes
for contracts) lives in `codeleaf.app.testing`, beside the factory it drives:
the kernel never imports the composition root.

Cross-cutting behaviour applied to every request by the platform: correlation
ids (`X-Correlation-ID`), structured access logs, request telemetry, CSRF
origin checks on cookie-authenticated writes, and `Idempotency-Key` replay.

Each concern is its own ASGI middleware (single responsibility), composed in
`codeleaf/app/factory.py`. Outermost first:

```
CORS
  -> CorrelationMiddleware          X-Correlation-ID on every response, even rejections
  -> OriginGuardMiddleware          policy object: SameOriginOrAllowList(cors_origins, trust_forwarded=prod)
  -> RequestTelemetryMiddleware     access log + request_stats timeline
  -> RequestGateMiddleware          paused features and maintenance (503), when a service provides RequestGate
  -> IdempotencyMiddleware          Idempotency-Key claim / replay
  -> EdgeCacheMiddleware            CDN cache headers on the declared public reads
  -> routers
```

* **Error envelope.** `common/http/envelope.py` builds the one error body
  (`error_body`, `internal_error_body`) and writes raw ASGI JSON responses
  (`send_json`); exception handlers and middlewares share it, so a 403 from the
  origin guard has the same shape as a 404 from a router.
* **Rate limiting** is split by role: `RateRuleCatalog` holds the named rules
  (defaults plus live overrides), `TokenBucket` takes tokens from a bucket
  store, and `RateLimiter` is the facade services register rules with. Routers
  depend only on the `RateLimitGate` protocol (`check(rule, subject)`).
  The rules named in `ADAPTIVE_RULES` (`app/factory.py`: runs, queries, exam
  submissions, the assistant) follow the load. `LoadMonitor` reads one
  `LoadSource` (the job queue or the request log) at most every 3 s,
  and `LoadPolicy` turns that into a multiplier for the declared limits. All
  other rules, such as sign-in and password reset, never change with the load,
  and without a reading every limit applies as declared.
* **Platform controls.** `platform_controls` keeps the feature switches,
  maintenance mode and the announcement in one live-settings document, which
  each instance caches for 10 s. Its `RequestGate` checks every `/api/v1` request, so
  services never check a switch and the classic routes obey it too. If the
  settings have never been readable, everything stays on. The browser reads
  `GET /api/platform/status`. A new switch is an entry in the service's
  `domain/catalogue.py` and its routes in `domain/routes.py`.
* **Persistence policies.** `LazyIndexes(collection, ttl=..., indexes=[...]).ensure()`
  is the thread-safe once-guard for stores that create indexes on first use
  (serverless cold starts never block on the database); `unacknowledged(collection)`
  gives fire-and-forget writes and is a no-op on in-memory mongomock. Stored
  datetimes are read back through `clock.as_utc`.

## Browser application (`web/`)

The browser app is made of classic scripts (no modules, no build step to run
it) that call the original `/api/...` endpoints. Scripts that belong together
share one global object and load in the order the page lists them.

```
web/
  index.html          App shell (workspace, playgrounds, exams, meetings)
  style.css           App styles
  css/                ide.css (shared dark tokens and controls), then one file per screen:
                      auth, exam-create, assistant, meeting, progress, platform
  js/                 Classic scripts: core/, ui/, utils/, features/ (exam.js, auth.js, ...)
    features/assistant/   Parts of ai_assistant.js: diff, in-editor review, diff view, Markdown, request, chats
    features/meeting/     Parts of meeting.js: ui, media, relay, stage, panels, lobby
  admin.html, admin.js, admin.css   Operations console at /admin
  admin/              Parts of the console: core, ui, parts, shell and views-*.js
  site-pages/         Content pages (/about, /faq, /guides/...)
  assets/, image*.png, robots.txt, sitemap.xml
```

* **classic_api service (anti-corruption layer).** The frontend is not aware
  of `/api/v1`. `codeleaf/services/classic_api` keeps every original
  `/api/...` route and answers it by calling the matching `/api/v1` endpoint
  in-process (`gateway.py`: `V1Gateway`). It then
  turns the reply back into the original response shape: flat
  `{"error", "code"}` errors, sorted keys and the original field names
  (`routes/exam_shapes.py`, for example). NDJSON answers go through
  `classic_stream`, whose `StreamingASGITransport` hands each line on as v1
  sends it. There is one route module per
  area (`routes/playground.py`, `auth_misc.py`, `workspace.py`,
  `exam_rooms.py`, `exam_participants.py`, `meeting.py`, `assistant.py`,
  `platform.py`, `admin.py`, `admin_control.py`). The
  services hold all business rules, and the adapter only translates.
* **Serving.** The `web` service serves the files and resolves the original
  page routes (`/j/<id>`, `/meeting/<id>/<user>`, `/<student>/submission`,
  site pages, `/admin`) through a chain of resolvers in
  `codeleaf/services/web/application/resolvers.py`.
* **Static delivery (CDN).** The build never changes `web/`. It
  (`scripts/build_web.py build`, run by the Vercel build) writes `public/`,
  which Vercel serves from its CDN without starting the function. That folder
  holds every file of `web/`, plus pages rewritten by
  `codeleaf/services/web/domain/optimize.py`:
  * back-to-back local scripts become one bundle, in the same order and at
    the same place in the page (3 script files for the app shell instead of 35),
    so a script must not have `"use strict"` at file level: the build refuses it;
  * bundles and stylesheets are copied to `_b/<name>.<hash>.<ext>` and cached
    for a year; images get `?v=<hash>`, so each image has one URL;
  * the 1280 px emblem is replaced by a 512 px copy (`derived/`, made by
    `build_web.py derive`) wherever it is shown, at 130 CSS px at most;
  * URLs become absolute, so nested screens load files from the CDN too.

  The build also writes one pre-rendered shell per fixed screen (`_shell/`).
  `vercel.json`'s rewrites and headers are generated from `APP_ROUTES`,
  `CONTENT_PAGES` and the cache policies (`build_web.py vercel`), and a test
  keeps them in sync. These go to the function: `/j/<room>`,
  `/meeting/<id>/<user>`, `/<student>/submission`, the API, and any path
  without a file. The function renders the same optimized pages
  (`SiteCache`), so both paths serve identical HTML. A test checks this.
* **Edge-cached reads.** Public GETs that are the same for every caller are
  shared by the CDN: bundled datasets, snippets, samples, SQL tables (1 day,
  and a new deployment starts with an empty cache), colleges (5 minutes) and
  the platform status (15 seconds).
  A service declares them in `ServiceModule.edge_cache()`, and
  `codeleaf/common/http/edge_cache.py` marks only 200 responses that set no
  cookie. Schema views are left out because analytics counts each one.
* **Telemetry and idempotency.** Request telemetry counts only `/api/v1/`
  calls, so a call that goes through the adapter is counted once. A duplicate
  write to a classic route waits for the first copy's answer and returns it,
  instead of answering 409.

## Deployment topology

Production is split across five Vercel projects, all built from this
repository. `codeleaf/app/topology.py` is the single source of truth, and
`scripts/deploy_layout.py write` generates each project's folder under
`deploy/` from it (a test keeps them in sync).

```
browser ──> codeleaf (web: CDN, no function)
              │  static files, pre-rendered shells
              │  /api/exam/*, /api/jobs/<id>~tag, /api/v1/exams|proctoring|media|notifications|webhooks/*
              ├──────────────> codeleaf-exam    (runs code: grading, exam runs)
              │  /api/sandbox|query|sql|sample|snippets|collections|schema|jobs/*, /api/v1/executions|jobs|mongo|sql|datasets/*,
              │  admin "drain queue" and "services"
              ├──────────────> codeleaf-engine  (runs code: playground runs)
              │  /api/meeting/*, /api/ai/*, /api/v1/meetings|assistant/*
              ├──────────────> codeleaf-collab
              │  everything else: /api/auth|admin|analytics|platform/*, /api/v1/auth|users|colleges|room-ids|admin|platform/*,
              │  /j/<room>, /meeting/<id>/<user>, /<student>/submission, /reset-password
              └──────────────> codeleaf-core
                                    all four (Mumbai, bom1) ──> MongoDB Atlas (Mumbai), each database on
                                    the cluster "Data placement" names (shared state)
```

* **Same app everywhere, traffic split by path.** Every backend runs
  `create_app()` with every service. All state is in the shared MongoDB, so
  in-process contracts, domain events, job handlers, room directories and the
  rate-limit catalogue stay complete in each project. For example, deleting
  a user in core still runs the exam and meeting clean-up in core, and an
  exam ending in exam still sends its email from exam. No request calls
  another project, so the split adds no network hop and no new failure mode.
  What it buys: each project scales, cold-starts and fails independently
  (a grading burst cannot slow meeting polls or sign-ins), and only exam and
  engine ship the code runtimes, so core and collab bundles are small and
  start fast.
* **Rewrites between projects of one account are internal.** The backend
  receives the visitor's IP (`x-forwarded-for`), the web host
  (`x-forwarded-host`), the cookies and the query string unchanged, NDJSON
  responses stream, and public cache headers are cached by the web project's
  edge. So sessions (host-only cookies on the web domain), IP rate limits,
  the origin guard and the edge-cached reads behave as on one domain.
  Browsers and emailed links only ever use the web domain.
* **Jobs.** Exam and engine have the code runtimes and run queued jobs, and
  either can run any job. Core and collab set `CODELEAF_RUN_JOBS=0` and never
  claim one. A job poll goes to a project that runs it: exam job ids carry a
  `~tag`. The admin console's "drain queue" and "services" pages are routed
  to engine, because they run jobs or report the runtimes.
* **Per project.** `deploy/<project>/api/index.py` sets `CODELEAF_PROJECT`,
  which prefixes instance ids in the admin console's request log and instance
  list, and the job and pre-warm switches. `vercel.json` sends every request
  to the function, and the build (`deploy_layout.py stage`) copies in what
  the project ships. `ignore.sh` skips a build when a push changed nothing
  the project uses. The admin console's deployment panel describes engine's
  deployment, because its services page is served there.
* **Configuration.** Every backend needs the production variables
  (`MONGO_URI`, `AUTH_SECRET_KEY` with the same value everywhere, mail, QStash,
  AI keys…). `scripts/vercel_env.py` writes a value to all of them at once.
  `PUBLIC_APP_URL`/`APP_BASE_URL` stays the web domain, so emailed links and
  the QStash exam-timer callback go through the web project.
* **Single deployment.** The root `vercel.json` and `api/index.py` still
  describe the whole platform as one function, which local runs and tests use
  too. Pointing the web project's Root Directory back at the repository
  root restores it.

## Data placement

Each service owns one database, so databases can live on different MongoDB
clusters with no change inside the services. `codeleaf/app/placement.py`
names which cluster holds each database, and `MongoProvider`
(`codeleaf/common/persistence/mongo.py`) hands each service its database on
that cluster. It opens one client per cluster, on first use.

| Variable | Holds | Why separate |
|---|---|---|
| `MONGO_URI` | accounts and sessions, admin, meetings, notifications, room numbers, anything unlisted | permanent data |
| `MONGO_URI_EXAM` | exam rooms and submissions, proctoring, exam media | a live exam's traffic |
| `MONGO_URI_JOBS` | the run and grading queue | constant claims, leases and polls |
| `MONGO_URI_PLATFORM` | request log, rate limits, idempotency keys, instance heartbeats, live settings and platform switches, visitor counters | written on every request |

Each cluster takes one workload, so an exam with hundreds of students cannot
use up the connections or operations budget that sign-ins and meetings need,
and each free-tier cluster brings its own storage, connection and throughput
limits. An unset variable keeps its databases on the default cluster, so a
single cluster still runs everything (local runs and tests do).

Moving data: `scripts/mongo_move.py plan|copy|verify` copies the databases a
newly set variable moves (indexes included, missing documents only, never
deleting), so it can run again after the switch. The old copies stay until
dropped, and unsetting the variable moves the app back. The admin console
lists each database on the cluster that holds it. The health check pings
every cluster. A new cluster must accept connections from anywhere
(`0.0.0.0/0` in Atlas Network Access), because Vercel functions have no
fixed IP.

## Meetings: direct links and the media server

Up to six people are connected browser to browser. From `MEETING_SFU_FROM`
(default 7) people the room API answers `mediaMode: "sfu"`, and the running call
moves to a LiveKit server, where everyone sends once; at `MEETING_MESH_AT`
(default 4) or fewer it moves back. A new path is opened before the old one is
closed. If the media server is down or not configured, direct links are used.

The media server needs long-lived UDP connections, so it cannot run on Vercel.
LiveKit Cloud and a self-hosted LiveKit work the same way; set on the project
that serves meetings (`codeleaf-collab`): `LIVEKIT_URL` (`wss://…`),
`LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`. Without all three, every meeting
stays on direct links.
