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
web/              Browser application (ES modules, no build step)
docs/             This guide, the design document (design.md), API guidelines
runtimes/         Sandbox runtime artifacts (CPython/Clang WASM, TeaVM)
scripts/          Build-time scripts (runtime precompilation)
api/index.py      Vercel entry point: `app = create_app()`
```

## Services

| Service            | Owns                                                        | Provides (contracts)                             |
|--------------------|-------------------------------------------------------------|--------------------------------------------------|
| `identity`         | accounts, sessions, sign-up/verification, password reset, profiles | `PrincipalResolver`, `UserDirectory`, `IdentityAdmin` |
| `notification`     | email transport and templates, exam emails                  | `Mailer`                                         |
| `room_registry`    | the shared 11-digit room-number space and reservations      | `RoomIdRegistry`                                 |
| `jobs`             | durable lease-based job queue, live queue settings          | `JobQueue`, `JobHandlerRegistry`, `JobsAdmin`    |
| `execution`        | sandboxed code runtimes, playground code runs, health probe | `CodeExecutor`                                   |
| `datasets`         | bundled practice datasets                                   | `DatasetCatalog`                                 |
| `mongo_playground` | mongo-shell query parsing/execution, schema, snippets       | `MongoQueryEngine`                               |
| `sql_playground`   | SQL validation, MySQL dialect, SQLite execution             | `SqlQueryEngine`                                 |
| `grading`          | judging answers (MCQ, coding, mongo, SQL)                   | `Grader`                                         |
| `exam`             | rooms, paper, participants, lifecycle, timer, leaderboard, results | `ExamDirectory`, `ExamAdmin`               |
| `proctoring`       | violation counting and limits                               | `ProctoringLedger`                               |
| `media`            | uploaded images, chunked uploads, scoped access             | `MediaScopes`, `MediaLibrary`                    |
| `meeting`          | meeting rooms, host election, chat/reaction events          | `MeetingAdmin`                                   |
| `assistant`        | AI code review with provider fallback                       | —                                                |
| `analytics`        | anonymous usage counters                                    | —                                                |
| `admin`            | operations console (admin identity, audit, live settings)   | —                                                |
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
  -> IdempotencyMiddleware          Idempotency-Key claim / replay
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
* **Persistence policies.** `LazyIndexes(collection, ttl=..., indexes=[...]).ensure()`
  is the thread-safe once-guard for stores that create indexes on first use
  (serverless cold starts never block on the database); `unacknowledged(collection)`
  gives fire-and-forget writes and is a no-op on in-memory mongomock. Stored
  datetimes are read back through `clock.as_utc`.

## Browser application (`web/`)

The frontend mirrors the backend: one feature module per service area,
composed at start-up, each one optional.

```
web/
  index.html        App shell: SEO head, CodeMirror (deferred), #app-header, #app-main, #app-dock
  css/              base.css (tokens + shared primitives), code-editor.css
  js/
    main.js         Composition root: builds ctx, reads GET /api/v1/health, boots features
    core/           Framework-free kernel: EventBus, Store, HttpClient, Router, ViewHost,
                    Extensions, FeatureRegistry, dom helpers, LocalStore; context.js documents ctx
    api/            One client class per backend service; createApi(http) wires them all
    contracts/      Extension-point names and the SPI features plug into (types only)
    ui/             Shared widgets: toast, dialogs, progress bar, rate-limit notice, code editor
    features/       <name>/index.js + model/ (or domain/) + presenters/ (or app/, controller/)
                    + services/ + views/ + <name>.css + tests/
      index.js      The manifest: the only file to edit to add or remove a feature
  admin/            Separate operations console (own session, CSRF), reuses core/ and base.css
  pages/            Server-rendered content pages (/about, /faq, /guides/...)
  assets/           Images and icons
```

* **Pluggable features.** A feature declares the backend services it needs
  (`requires`). `FeatureRegistry` enables it only when `/api/v1/health` lists
  them, so switching a service off with `CODELEAF_SERVICES` removes its UI too.
* **Dependency injection.** Features receive `ctx` in `setup(ctx)` and never
  import each other or read globals. They talk through events (`auth:changed`,
  `auth:required`, …) and extension points (`shell.nav`, `workspace.runners`,
  `workspace.session`) whose names and contracts live in `js/contracts/`, the
  frontend twin of `codeleaf/contracts`. A plug-in depends on the contract,
  never on the feature that provides it. A missing provider yields `null`, and
  the consumer hides the dependent UI (Null-object behaviour, as on the backend).
* **One HTTP path.** `HttpClient` handles the error envelope (`ApiError`),
  `Idempotency-Key` on every write, safe retries, NDJSON progress and following
  `202 {job}` responses, so features call `ctx.api.<service>.<method>()` only
  (never `fetch`), and only from their composition root and services.
* **MVP.** A DOM-free presenter (or controller) owns a feature screen's state
  in a `Store`, its rules and its orchestration, and receives API clients and
  the `UiPort` (`js/contracts/ui.js`: toast, confirm, prompt) by injection.
  Views render and wire events only; they never call `ctx.api` directly.
  Examples: `features/exam/presenters/`, `features/auth/presenters/`,
  `features/assistant/app/presenter.js`, `admin/js/presenters/`.
* **Views.** `ctx.view.mount(setup, {layout})` keeps exactly one page mounted
  and runs its cleanup on navigation; long-lived UI (the meeting dock, tours)
  renders into `ctx.dock` instead.
* **Styles.** Feature stylesheets load only when the feature is enabled, use
  the tokens in `base.css`, and prefix their classes with the feature name.
* **Strategies at the edges.** Where a capability has several backends the
  feature depends on one interface: the workspace reads and writes files
  through a `FileSource` (browser storage, a local folder via the File System
  Access API, or a read-only folder snapshot), and file previews pick a
  renderer by file kind.
* **Tests.** Pure logic and presenters live in DOM-free modules tested with
  `node --test "web/js/**/*.test.js" "web/admin/js/tests/*.test.js"`.
