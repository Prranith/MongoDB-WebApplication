# CodeLeaf design (HLD and LLD)

This document describes how CodeLeaf is built today: the high-level design
(system, services, communication, deployment, security) and the low-level
design (kernel classes, service internals, state machines, patterns). It is
written from the current code; every path it cites exists in the repository.

Companion documents:

* [architecture.md](architecture.md): the layout and the design rules every change must follow.
* [api-guidelines.md](api-guidelines.md): REST conventions, the error envelope, jobs and streaming.

Contents

1. [System context](#1-system-context)
2. [Service map](#2-service-map)
3. [Communication](#3-communication)
4. [Request lifecycle](#4-request-lifecycle)
5. [Frontend architecture](#5-frontend-architecture)
6. [Deployment and scaling](#6-deployment-and-scaling)
7. [Security model](#7-security-model)
8. [Kernel classes](#8-kernel-classes)
9. [Inside a service: exam](#9-inside-a-service-exam)
10. [State machines](#10-state-machines)
11. [Design-pattern catalogue](#11-design-pattern-catalogue)
12. [SOLID in practice](#12-solid-in-practice)
13. [Checklists: new service, original frontend calls](#13-checklists)

---

# High-level design

## 1. System context

CodeLeaf is a single deployable application: one FastAPI ASGI app
(`api/index.py` calls `create_app()` from `codeleaf/app/factory.py`) that
serves the REST API under `/api/v1`, the original `/api/...` routes through the `classic_api` adapter, the
browser app (`web/index.html`), the operations console (`web/admin.html`)
and the content pages (`web/site-pages/`). On Vercel it runs as one Python function (`vercel.json` routes
every path to `api/index.py`).

| Actor | Uses |
|---|---|
| Student | workspace, playgrounds, joining and taking proctored exams, meetings |
| Mentor | creating exams (paper, datasets, schedule), live monitor, results, result e-mails |
| Meeting participant | WebRTC calls with chat, reactions and editor-follow |
| Operator | the operations console at `/admin` (own sign-in, roles, audit trail): accounts, exams, meetings, queue, limits, feature switches |

```mermaid
flowchart LR
    student(["Student"])
    mentor(["Mentor"])
    member(["Meeting participant"])
    operator(["Operator"])

    subgraph browser["Browser"]
        spa["Original browser app<br/>web/index.html + web/js"]
        console["Operations console<br/>web/admin.html"]
    end

    subgraph vercel["Vercel: one Python function"]
        app["FastAPI app<br/>api/index.py -> codeleaf.app.create_app"]
    end

    mongo[("MongoDB<br/>one database per service")]

    subgraph optional["Optional externals"]
        mail["Mail transport<br/>Gmail API or SMTP"]
        ai["AI providers<br/>Groq, Gemini"]
        qstash["QStash<br/>exam timer webhooks"]
        upstash["Upstash Redis<br/>visitor counters"]
    end

    peers["PeerJS signalling and STUN<br/>(browser to browser media)"]

    student --> spa
    mentor --> spa
    member --> spa
    operator --> console
    spa -->|"REST /api/v1, NDJSON"| app
    console -->|"REST /api/v1/admin"| app
    app --> mongo
    app -.-> mail
    app -.-> ai
    app -.->|"publish delayed call"| qstash
    qstash -.->|"POST /api/v1/webhooks/exam-timer"| app
    app -.-> upstash
    spa -.-> peers
```

Every external is optional and selected from the environment:

* mail: `MAIL_TRANSPORT` (`gmail_api`, `smtp`, `console`) chosen by
  `codeleaf/services/notification/infrastructure/transports/factory.py`;
* AI: `AI_PROVIDER` / `AI_PROVIDER_FALLBACKS` built by
  `codeleaf/services/assistant/application/providers.py`;
* exam timer: QStash only when `QSTASH_TOKEN` is set and the public URL is
  https (`_scheduler` in `codeleaf/services/exam/module.py`); otherwise
  `NullTimerScheduler` and the exam ends on the next read (see 10.1);
* visitor counters: Upstash when configured, otherwise MongoDB (`_store` in
  `codeleaf/services/analytics/module.py`);
* without `MONGO_URI` (development and tests only) every service uses one
  in-memory mongomock client (`codeleaf/common/persistence/mongo.py`).

## 2. Service map

Each service is a package under `codeleaf/services/<name>` whose `module.py`
declares a `Module(ServiceModule)` with `provides`, `requires` and `optional`
contract types. The table is read from those declarations.

| Service | Provides | Requires | Optional | Database |
|---|---|---|---|---|
| `identity` | `PrincipalResolver`, `UserDirectory`, `IdentityAdmin`, `AccountAdmin` | `Mailer` | | `codeleaf_auth` |
| `notification` | `Mailer` | | `ExamDirectory`, `UserDirectory` | `codeleaf_notification` |
| `room_registry` | `RoomIdRegistry` | | | `codeleaf_room_registry` |
| `jobs` | `JobQueue`, `JobHandlerRegistry`, `JobsAdmin` | | | `codeleaf_jobs` |
| `execution` | `CodeExecutor` | `JobQueue`, `JobHandlerRegistry` | | none (runtimes on disk) |
| `datasets` | `DatasetCatalog` | | | none (bundled JSON in `data/`) |
| `mongo_playground` | `MongoQueryEngine` | `DatasetCatalog` | | none (fresh mongomock per query) |
| `sql_playground` | `SqlQueryEngine` | `DatasetCatalog` | | none (private in-memory SQLite per run) |
| `grading` | `Grader` | `CodeExecutor` | `MongoQueryEngine`, `SqlQueryEngine` | none (stateless, no HTTP routes) |
| `exam` | `ExamDirectory`, `ExamAdmin`, `ExamOperations` | `RoomIdRegistry`, `Grader`, `JobQueue`, `JobHandlerRegistry` | `MongoQueryEngine`, `SqlQueryEngine`, `CodeExecutor`, `ProctoringLedger`, `MediaScopes`, `MediaLibrary` | `codeleaf_exam` |
| `proctoring` | `ProctoringLedger` | `ExamDirectory` | | `codeleaf_proctoring` |
| `media` | `MediaScopes`, `MediaLibrary` | | | `codeleaf_media` (GridFS on a real cluster) |
| `meeting` | `MeetingAdmin` | `RoomIdRegistry` | | `codeleaf_meeting` |
| `assistant` | | | `httpx.BaseTransport` (egress proxy or test double) | none |
| `analytics` | | | | `codeleaf_analytics` or Upstash |
| `platform_controls` | `PlatformControls`, `RequestGate` | | `PrincipalResolver`, `ExamDirectory`, `MeetingAdmin` | one document in `codeleaf_platform.live_settings` |
| `admin` | | | `IdentityAdmin`, `AccountAdmin`, `ExamAdmin`, `ExamOperations`, `MeetingAdmin`, `JobsAdmin`, `MediaLibrary`, `PlatformControls` | `codeleaf_admin` |
| `classic_api` | | | | none (adapter: original `/api/...` routes onto `/api/v1`) |
| `web` | | | `RoomIdRegistry` | none (serves files under `web/`) |

The platform itself (not a service) owns `codeleaf_platform`
(`rate_buckets`, `live_settings`, `request_log`, `instances`,
`idempotency_keys`) and puts `RateLimiter`, `RequestLog` and
`InstanceMonitor` in the container (`create_platform` in
`codeleaf/app/factory.py`). The admin service resolves those three directly.

Database names are defaults; each can be overridden from the environment in
the service's `config.py` (for example `EXAM_DB_NAME`).

### Dependency graph

Solid arrows are `requires` (hard: start-up fails without a provider);
dotted arrows are `optional` (resolved lazily; the consumer degrades).
Arrows point from consumer to provider.

```mermaid
flowchart LR
    identity --> notification
    notification -.-> exam
    notification -.-> identity
    execution --> jobs
    mongo_playground --> datasets
    sql_playground --> datasets
    grading --> execution
    grading -.-> mongo_playground
    grading -.-> sql_playground
    exam --> room_registry
    exam --> grading
    exam --> jobs
    exam -.-> mongo_playground
    exam -.-> sql_playground
    exam -.-> execution
    exam -.-> proctoring
    exam -.-> media
    proctoring --> exam
    meeting --> room_registry
    admin -.-> identity
    admin -.-> exam
    admin -.-> meeting
    admin -.-> jobs
    admin -.-> media
    admin -.-> platform_controls
    platform_controls -.-> identity
    platform_controls -.-> exam
    platform_controls -.-> meeting
    web -.-> room_registry
    assistant
    analytics
```

`ModuleLoader.order` (`codeleaf/common/kernel/loader.py`) sorts the enabled
modules with Kahn's algorithm. Required edges must form a DAG; optional edges
only break ties, so the mutual optional use between `exam` and `proctoring`
(and between `notification` and `identity`) is legal. With every service
enabled and no `CODELEAF_SERVICES`, the current registration order is:
`room_registry, jobs, execution, datasets, mongo_playground, sql_playground,
grading, media, meeting, assistant, analytics, classic_api, web, notification,
identity, exam, proctoring, platform_controls, admin`. Routers are mounted in that order except that
`web` (the SPA catch-all) is always mounted last.

## 3. Communication

Services never import each other. They meet in four ways, all defined in
`codeleaf/contracts`.

### 3.1 Synchronous contracts (container)

A provider binds a Protocol in `register()`; a consumer resolves it:

* required: `ctx.container.resolve(T)` inside `register()` (the provider is
  guaranteed to have registered first);
* optional: `ctx.container.lazy(T)` returns a getter called per use, or
  `resolve_optional(T)` in `start()`. A missing provider yields `None` and the
  consumer wraps it so callers never null-check (for example
  `LedgerViolationCounter` in `codeleaf/services/exam/application/violations.py`
  returns empty counts when proctoring is off).

Contracts are role-sized. `Grader` (`codeleaf/contracts/assessment.py`) is the
union of `AnswerGrader` and `SandboxRunner`; exam's grading job depends only
on `AnswerGrader`, its run job only on the runner role.

### 3.2 Domain events

Events are frozen dataclasses in `codeleaf/contracts/events.py`, published on
`ctx.events` (`InProcessEventBus` in `codeleaf/common/events.py`) and
subscribed in each module's `start()`. Delivery is synchronous, in-process and
best-effort: a failing subscriber is logged and isolated. Subscribers must be
idempotent.

| Event | Publisher (file) | Subscribers (module.py wiring) |
|---|---|---|
| `UserRegistered` | identity, `codeleaf/services/identity/application/signup.py`, `account_admin.py` | admin |
| `UserDeleted` | identity, `codeleaf/services/identity/application/deletion.py` | exam (`removal.on_user_deleted`: purge hosted exams, unlink the account); meeting (`roster.on_user_deleted`); admin (erases the name and e-mail from the audit trail) |
| `ExamScheduled` | exam, `codeleaf/services/exam/application/authoring.py` | notification (`on_scheduled`) |
| `ExamStarted` | exam, `codeleaf/services/exam/application/lifecycle.py` | notification (`on_started`) |
| `ExamEnded` | exam, `codeleaf/services/exam/application/lifecycle.py` | notification (`on_ended`: results e-mails) |
| `ExamEmailRequested` | exam, `codeleaf/services/exam/application/email_requests.py` | notification (`on_email_requested`) |
| `ExamPurged` | exam, `codeleaf/services/exam/application/removal.py` | media (`on_exam_purged`); proctoring (`on_exam_purged`) |
| `ParticipantReinstated` | exam, `codeleaf/services/exam/application/moderation.py` | proctoring (`on_participant_reinstated`: reset counts) |
| `ViolationLimitReached` | proctoring, `codeleaf/services/proctoring/application/reporting.py` | exam (`moderation.on_violation_limit`: remove the student) |
| `MeetingClosed` | meeting, `codeleaf/services/meeting/application/mutations.py` | admin |
| `MongoQueryExecuted` | mongo_playground, `codeleaf/services/mongo_playground/application/service.py` | analytics (`on_query_executed`) |
| `CollectionSchemaViewed` | mongo_playground, `codeleaf/services/mongo_playground/application/service.py` | analytics (`on_schema_viewed`) |
| `CodeExecuted` | execution, `codeleaf/services/execution/application/executor.py` | none today |

The admin service also keeps the account, exam and meeting events above (all
but `ExamEmailRequested`) for the console's event stream, without names or
e-mail addresses
(`codeleaf/services/admin/application/event_recorder.py`).

```mermaid
flowchart LR
    identity -- UserDeleted --> exam
    identity -- UserDeleted --> meeting
    exam -- "ExamScheduled, ExamStarted,<br/>ExamEnded, ExamEmailRequested" --> notification
    exam -- ExamPurged --> media
    exam -- "ExamPurged, ParticipantReinstated" --> proctoring
    proctoring -- ViolationLimitReached --> exam
    mongo_playground -- "MongoQueryExecuted,<br/>CollectionSchemaViewed" --> analytics
```

### 3.3 The job queue (long work)

`codeleaf/services/jobs` provides a durable, lease-based queue shared by every
instance (`codeleaf/contracts/jobs.py`). Owners register a handler per kind in
`start()` and submit `JobSpec`s.

| Kind | Submitted by | Handler |
|---|---|---|
| `execution.run` | `PlaygroundRuns.submit`, `codeleaf/services/execution/application/runs.py` | `PlaygroundRuns.handle` |
| `exam.grade` | `Submissions.submit`, `codeleaf/services/exam/application/submissions.py` | `GradingJob.grade`, `codeleaf/services/exam/application/grading.py` |
| `exam.run` | `Runs`, `codeleaf/services/exam/application/runs.py` | `RunJobHandler.handle`, `codeleaf/services/exam/application/run_jobs.py` |

Key properties:

* **No worker process.** Requests that are already open (the submitting
  request while it waits, a job poll, the `POST /api/v1/jobs/drain` webhook)
  take turns running queued work while fewer than `slots` jobs run across all
  instances (`codeleaf/services/jobs/application/drainer.py`).
* **Leases.** A claim sets `worker` and `leaseUntil`; `LeaseKeeper`
  (`codeleaf/services/jobs/application/lease.py`) renews the job lease and its
  serial-key lock every third of the lease while the handler runs. A job
  whose lease expired is claimable again, so only a dead worker loses its job.
* **Spec options.** `priority` (interactive before background), `serial_key`
  (never run concurrently: one student's grading), `supersede_scope` (a newer
  submission cancels older queued ones), `dedupe_key` (a retried submission
  returns the existing job).
* **Failure policy.** `JobRejected` and `AppError` fail at once; other
  exceptions retry with linear backoff up to `maxAttempts`
  (`codeleaf/services/jobs/domain/policies.py`).
* **Fallback.** When the queue is switched off in live settings, or its store
  is unreachable, `InlineRunner` runs the handler directly.
* **Waiting time.** A queued job carries `estimatedWaitSeconds`, worked out from
  the waiting and running jobs, the slots and the recent average run time
  (`codeleaf/services/jobs/application/pulse.py`, `domain/estimate.py`). A free
  slot goes to whichever waiting caller asks first, so it is an average, not
  a promise.
* **HTTP mapping.** `http_outcome(view)`: done 200, queued/running 202
  `{"job": ...}`, failed its error status, superseded 409.

### 3.4 Plug-in registries

Generic services expose a registry; owners register plug-ins in `start()`, so
the generic service never learns about its clients.

| Registry (contract) | Plug-ins registered |
|---|---|
| `RoomIdRegistry.register_directory` (`codeleaf/contracts/room_ids.py`) | exam: `ExamRoomDirectory`; meeting: `MeetingRoomDirectory`. The registry asks each directory whether it owns a number (`codeleaf/services/room_registry/application/directories.py`). |
| `MediaScopes.register` (`codeleaf/contracts/media.py`) | exam: `ExamMediaPolicy` for scope `"exam"` (`codeleaf/services/exam/application/registrations.py`) |
| `JobHandlerRegistry.register` | execution and exam job kinds (3.3) |

## 4. Request lifecycle

### 4.1 Middleware and routing

`create_app` in `codeleaf/app/factory.py` composes one ASGI middleware per
concern. Outermost first:

```mermaid
flowchart TB
    req(["HTTP request"]) --> cors
    cors["CORSMiddleware<br/>only when CORS_ORIGINS is set"] --> corr
    corr["CorrelationMiddleware<br/>X-Correlation-ID on every response"] --> origin
    origin["OriginGuardMiddleware<br/>CSRF: SameOriginOrAllowList on unsafe /api/ calls"] --> tele
    tele["RequestTelemetryMiddleware<br/>access log, request_log, instance stats"] --> gate
    gate["RequestGateMiddleware<br/>paused features and maintenance: 503"] --> idem
    idem["IdempotencyMiddleware<br/>Idempotency-Key claim or replay"] --> edge
    edge["EdgeCacheMiddleware<br/>CDN cache headers on public reads"] --> routers
    routers["Service routers<br/>in module order, web last"] --> handlers
    handlers["Exception handlers<br/>codeleaf/common/http/errors.py"]
```

* Middlewares live in `codeleaf/common/http/` (`middleware.py`,
  `request_gate.py`, `idempotency.py`, `edge_cache.py`). Telemetry skips
  `/api/v1/admin/` (the console's own polling).
* **Request gate.** `PlatformGate`
  (`codeleaf/services/platform_controls/api/gate.py`) refuses a call to a
  paused feature, or any call that maintenance closes, with 503
  `FEATURE_DISABLED`. The switches come from memory (refreshed every 10 s).
  People already in an exam or meeting can still come back while joining is
  paused, and maintenance leaves running rooms and signing in open unless the
  administrator includes them. The console, health check, status and webhooks always stay open.
* Routers are thin: parse, check (`Depends(require_user)`,
  `Depends(rate_limited(limiter, "rule"))`), call a use case, map the result.
* **Error envelope.** Every failure becomes
  `{"error": {"code", "message", "details"}}`: `AppError` subclasses
  (`codeleaf/common/errors.py`) map to their status, validation errors to 422
  `VALIDATION_FAILED`, unknown exceptions to a generic 500. Middlewares write
  the same body with `send_json` from `codeleaf/common/http/envelope.py`.
* **Idempotency.** For POST/PUT/PATCH/DELETE with a key, scoped to the
  session (or trusted IP) plus method and path: same key and body replays the
  stored response (`Idempotent-Replayed: true`); still running is 409
  `IDEMPOTENCY_IN_PROGRESS`; a different body is 422 `IDEMPOTENCY_KEY_REUSED`.
  Errors, streams, large bodies and cookie-setting responses are not stored.

### 4.2 NDJSON progress and the 202 job flow

`respond(request, work)` in `codeleaf/common/http/streaming.py` runs the
blocking work in a thread. With `Accept: application/x-ndjson` it streams
`progress` lines (reported from deep code via `codeleaf/common/progress.py`),
`heartbeat` lines after 5 s of silence and a final
`{"type":"result","status":...,"body":...}` with the same status and body the
JSON path would return. The engines report each stage as they reach it
(validate, prepare, compile, link, load, run), for every language, SQL and
MongoDB; while an answer is graded, query stages come without their figures. On the
original routes `classic_stream` (`codeleaf/services/classic_api/gateway.py`)
first says the request was received, then passes the lines on one by one and
ends with `{"type":"result","httpStatus":...,"data":...}`; the browser shows
them with `web/js/ui/exec_progress.js`. Job-backed endpoints wrap `http_outcome`, so a queued
job arrives as a result line with status 202, and the client follows it through
`GET /api/v1/jobs/{id}` (the original frontend uses `/api/jobs/{id}` on the adapter).

### 4.3 Sequence: a playground code run

```mermaid
sequenceDiagram
    autonumber
    participant UI as code-runner feature
    participant HC as HttpClient
    participant MW as Middleware chain
    participant R as execution router
    participant PR as PlaygroundRuns
    participant Q as JobQueueService
    participant DR as Drainer and JobRunner
    participant SX as SandboxExecutor
    participant DB as codeleaf_jobs

    UI->>HC: executions.run(request, onProgress)
    HC->>MW: POST /api/v1/executions (Idempotency-Key, Accept NDJSON)
    MW->>R: correlation, origin check, telemetry, idempotency claim
    R->>R: rate_limited execution.run
    R->>PR: submit(RunCommand, owner) inside respond()
    PR->>Q: submit(JobSpec execution.run, wait_seconds)
    Q->>DB: insert job (queued)
    loop until done or wait elapsed
        Q->>DR: step(prefer this job)
        DR->>DB: claim (running, lease)
        DR->>SX: handler PlaygroundRuns.handle, lease renewed meanwhile
        SX->>SX: precheck, admission, RunnerRegistry.get(language), run
        SX-->>HC: progress lines (NDJSON)
        SX->>SX: publish CodeExecuted
        DR->>DB: finish (done, result)
    end
    alt finished in time
        Q-->>R: JobView done
        R-->>HC: result line, status 200, run report
    else still queued
        Q-->>R: JobView queued with position
        R-->>HC: result line, status 202, job id
        loop JobPoller backoff
            HC->>MW: GET /api/v1/jobs/{id}
            MW->>Q: poll (helps drain, this job first)
            Q-->>HC: 202 job or 200 result
        end
    end
    HC-->>UI: result
```

### 4.4 Sequence: exam submit and grade

```mermaid
sequenceDiagram
    autonumber
    participant SW as StudentWork (exam feature service)
    participant API as ExamsApi and HttpClient
    participant WR as exam work_router
    participant SUB as Submissions
    participant ACC as ExamAccess and ExamLifecycle
    participant Q as JobQueue contract
    participant GJ as GradingJob
    participant G as Grader contract (grading service)
    participant ST as exam stores

    SW->>API: submit(roomId, questionId, answer)
    API->>WR: POST /api/v1/exams/{id}/submissions
    WR->>WR: limiter.check exam.submit (or exam.run for a dry run)
    WR->>SUB: submit(room, principal, SubmitCommand) via work_response
    SUB->>ACC: as_participant (applies due auto start or timer end)
    SUB->>SUB: exam.require(SUBMIT), answer checked against the stored question
    SUB->>Q: submit exam.grade (serial key per student, supersede per question, dedupe key)
    Q->>GJ: grade(JobContext) when a slot is free
    GJ->>ST: load exam and participant (rejects removed students)
    GJ->>ST: reserve a hidden-case reveal when allowed
    GJ->>G: grade(GradableQuestion, Answer, datasets, options)
    G->>G: QuestionGraderRegistry picks MCQ, coding, Mongo or SQL strategy
    G-->>GJ: GradeResult
    GJ->>ST: record_grade, recompute standing with ScorePolicy, set_standing
    GJ-->>Q: result body (hidden cases carry no data)
    Q-->>WR: JobView done or queued
    WR-->>API: 200 result or 202 job (JSON or NDJSON)
    API-->>SW: graded result (JobPoller follows a 202)
```

Autosaves (`autosave: true`) skip the queue and are stored inline as drafts.

### 4.5 An assistant turn

`POST /api/v1/assistant/turns` (`/api/ai/chat` on the adapter) takes a message,
the open file, an optional selection, recent history and a mode: `ask` only
answers, `edit` may change the file. `TurnService`
(`codeleaf/services/assistant/application/turns.py`) streams the model's words
as progress lines. In edit mode the model writes search/replace blocks;
`apply_edits` (`domain/edits.py`) applies a block only where its lines are found
exactly once, and the answer lists every block left out with the reason.
The browser compares the returned file with the user's own and draws the changes in
the editor (`web/js/features/assistant/review.js`). The document changes only
when the user keeps a change. When the client leaves, the model call stops.

## 5. Frontend architecture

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
    features/meeting/     Parts of meeting.js: ui, media, stage, panels, lobby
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


## 6. Deployment and scaling

* **Projects.** Production is five Vercel projects: a static web project
  that rewrites API paths, and four backends (core, exam, engine, collab)
  that each run the whole app and serve one share of the paths
  (`codeleaf/app/topology.py`; [architecture.md](architecture.md#deployment-topology)).
  Each backend scales and cold-starts on its own; they share only MongoDB.
* **Serverless instances.** Vercel starts as many instances of each backend's
  function as traffic needs (`maxDuration` 60 s). Static
  pages, scripts, styles and images never reach it: the CDN serves them from
  `public/` (section 5). Runtimes
  are precompiled at build time by `scripts/precompile_runtimes.py`.
* **Data placement.** Databases can be spread over several MongoDB clusters by
  workload (exam, job queue, per-request platform data, everything else):
  `codeleaf/app/placement.py`, [architecture.md](architecture.md#data-placement).
* **Statelessness.** All shared state lives in MongoDB. In-process state is
  only caches (`TTLCache` in `codeleaf/common/cache.py`, session lookups in
  `codeleaf/services/identity/application/sessions.py`), warm runtimes and
  locks. Indexes are created lazily on first use (`LazyIndexes`), so cold
  starts do not block on the database.
* **Multi-instance safety.**
  * Exam transitions are conditional updates on the source statuses from the
    lifecycle table, so exactly one instance wins (`ExamTransitions` in
    `codeleaf/services/exam/application/ports.py`); seats are claimed
    atomically (`SeatLedger`).
  * Jobs: leases, renewal, serial-key locks (`codeleaf/services/jobs/infrastructure/mongo_locks.py`),
    dedupe keys and supersede scopes.
  * Writes: idempotency keys (pending 120 s, done 24 h).
* **Rate limits.** Token buckets in `rate_buckets` with optimistic versioning
  (`codeleaf/common/ratelimit.py`). Each module defines its rules in
  `register()`; there are 23 today. For example, `execution.run` allows 5 at once,
  then one every 6 s; `exam.submit` 3, then one every 10 s; `jobs.poll` 60, then
  one every 0.5 s; `admin.login` 6, then one every 50 s.
  A 429 carries `Retry-After`; the browser counts it down (`RateLimitNotice` in
  `web/js/core/api.js`).
* **Limits that follow the load.** Seven rules (`ADAPTIVE_RULES` in
  `codeleaf/app/factory.py`: runs, queries, exam submissions, the assistant)
  are multiplied by 0.5 to 1.5: more room while the platform is quiet, less
  while it is busy (`codeleaf/common/load.py`). The load is the job queue or
  the requests per minute, whichever is under more pressure. Both are read
  from MongoDB, so all instances measure the same platform. Load
  never spaces a caller's requests more than 45 s apart. These numbers are
  defaults the console can change. The security rules (sign-in, codes,
  passwords) never follow the load.
* **Live settings.** `LiveSettings` (`codeleaf/common/live_settings.py`)
  keeps operator overrides in MongoDB, cached per instance for a few seconds:
  rate-limit rules and the numbers behind the adaptive ones
  (`codeleaf_platform.live_settings`), the platform switches (same collection)
  and queue settings
  (`enabled`, `slots`, `leaseSeconds`, `maxAttempts` in `codeleaf_jobs.settings`).
  Administrators change them from the console without a redeploy.
* **Retention and TTL.** Expiry is by MongoDB TTL indexes on `expireAt`
  fields: exam data slides 24 h after last use (`ROOM_RETENTION_SECONDS`,
  `RetentionPolicy` in `codeleaf/services/exam/domain/retention.py`), jobs
  3 days after finishing, request log 7 days, instance heartbeats 1 hour,
  admin audit 365 days, the console's platform events 30 days, media 30 days, proctoring ledgers 7 days, meetings
  24 h, plus OTP, reset and session expiry in identity.

## 7. Security model

* **User sessions.** `POST /api/v1/auth/sessions` sets the HttpOnly,
  SameSite=Lax `codeleaf_session` cookie
  (`codeleaf/services/identity/api/cookies.py`). The server stores only token
  digests (`codeleaf/services/identity/application/tokens.py`). Passwords are
  scrypt or pbkdf2 hashes with bounded parameters
  (`codeleaf/services/identity/infrastructure/password_hashing.py`).
  `SessionManager` is the platform's `PrincipalResolver`; endpoints declare
  `Depends(require_user)` (`codeleaf/common/security.py`).
* **CSRF.** `OriginGuardMiddleware` refuses unsafe `/api/` requests whose
  `Origin` is neither same-origin nor in `CORS_ORIGINS` (403
  `ORIGIN_REJECTED`). Webhooks without an Origin must authenticate otherwise:
  the QStash timer by signature (`UpstashSignatureVerifier`), the job drain by
  `X-Drain-Secret` compared in constant time (a wrong secret looks like 404).
* **Admin identity.** A separate account from `ADMIN_EMAIL`,
  `ADMIN_PASSWORD_HASH` and `ADMIN_ROLE`
  (`codeleaf/services/admin/infrastructure/accounts.py`), its own
  `codeleaf_admin` cookie (path `/api/v1/admin`, SameSite=Strict), an
  `X-CSRF-Token` on every non-GET, roles with `view`, `operate` or `administer`
  permissions (`codeleaf/services/admin/domain/roles.py`) checked by `AdminGuard`
  (`codeleaf/services/admin/api/guard.py`), and an audit trail of every action.
  Only a super admin has `administer`: feature switches, maintenance and
  deleting finished jobs. Changes to accounts, exams and meetings go through the owning
  service's contract, so its rules hold for administrators too.
* **Sandboxing code.** All code runs in the execution service: CPython and
  Clang programs as WASI modules under wasmtime
  (`codeleaf/services/execution/infrastructure/sandbox/wasi.py`), JavaScript
  in QuickJS with no process, require, filesystem or network
  (`.../sandbox/javascript_runner.py`), Java in warm JVMs that enforce the
  bytecode verifier, started under a seccomp filter on Linux
  (`.../sandbox/java/jdk.py`, `.../sandbox/java/seccomp_exec.py`). Prechecks
  per language and admission control bound the work.
* **Sandboxing queries.** Mongo queries are parsed, then pass a `PolicyChain`
  (`ForbiddenOperatorPolicy`, `RegexSafetyPolicy`) in
  `codeleaf/services/mongo_playground/domain/policies.py`, and run against a
  fresh mongomock database. SQL statements pass a rule chain
  (`codeleaf/services/sql_playground/domain/validation.py`) and run in a
  private SQLite database with an authorizer and a time budget
  (`codeleaf/services/sql_playground/infrastructure/sqlite_sandbox.py`).
* **Secrets only from env.** Every setting is parsed by `Env` into a frozen
  config dataclass (`codeleaf/common/config.py`, each service's `config.py`).
  Production refuses to start without `MONGO_URI` and `CODELEAF_SECRET_KEY`.
  Error messages never carry stack traces or secrets.

---

# Low-level design

## 8. Kernel classes

```mermaid
classDiagram
    class Container {
        -dict _instances
        -dict _factories
        +provide(interface, instance, replace)
        +provide_factory(interface, factory, replace)
        +resolve(interface) T
        +resolve_optional(interface) Optional~T~
        +lazy(interface) Callable
        +has(interface) bool
    }
    class ServiceModule {
        <<abstract>>
        +str name
        +tuple provides
        +tuple requires
        +tuple optional
        +register(ctx)*
        +routers(ctx) list
        +start(ctx)
    }
    class ServiceContext {
        <<frozen dataclass>>
        +AppSettings settings
        +Env env
        +Container container
        +EventBus events
        +Clock clock
        +MongoProvider mongo
        +RateLimiter rate_limiter
    }
    class ModuleLoader {
        +load(names, extra) list
        +order(modules) list
    }
    class EventBus {
        <<interface>>
        +publish(event)
        +subscribe(event_type, handler)
    }
    class InProcessEventBus
    class RecordingEventBus {
        +list published
        +of_type(event_type) list
    }
    class DomainEvent {
        <<frozen dataclass>>
        +datetime occurred_at
        +event_type str
    }
    class Platform {
        +AppSettings settings
        +ServiceContext context
        +list modules
        +RequestLog request_log
        +InstanceMonitor instances
    }

    ServiceContext --> Container
    ServiceContext --> EventBus
    InProcessEventBus ..|> EventBus
    RecordingEventBus --|> InProcessEventBus
    EventBus ..> DomainEvent
    ModuleLoader ..> ServiceModule : discovers and orders
    ServiceModule ..> ServiceContext : register, routers, start
    Platform --> ServiceContext
    Platform --> ServiceModule
```

* `Container` (`codeleaf/common/kernel/container.py`): thread-safe, keyed by
  interface type; `provide_factory` is a lazy singleton; providing twice
  raises unless `replace=True`.
* `ServiceModule` / `ServiceContext` (`codeleaf/common/kernel/module.py`):
  the plug-in contract. `register` builds objects and binds `provides`;
  `routers` is called after every module registered; `start` (a Template
  Method hook) wires subscriptions, plug-ins and warm-up.
* `ModuleLoader` (`codeleaf/common/kernel/loader.py`): imports
  `codeleaf.services.<name>.module.Module`, rejects duplicate providers and
  missing required providers (`ModuleGraphError` names them), then orders.
* `EventBus` (`codeleaf/common/events.py`): a Protocol, so a durable
  implementation could replace `InProcessEventBus` without touching
  publishers or subscribers. `RecordingEventBus` is for tests.
* `Platform` / `create_platform` / `create_app` (`codeleaf/app/factory.py`):
  the composition root. `Harness` (`codeleaf/app/testing.py`, beside the
  factory it drives, so the kernel never imports the composition root) builds the
  same app with chosen services, in-memory Mongo, a recording bus, a frozen
  clock and `fakes_module` for contracts.

Boot sequence: `create_platform` builds settings, clock, Mongo, rate limiter,
container and context; loads and orders modules; calls `register` on each.
`create_app` mounts `/api/v1/health`, each module's routers (web last), the
middleware stack, then calls `start` on each module.

## 9. Inside a service: exam

```
codeleaf/services/exam/
  module.py         composition root: builds stores, use cases, adapters; binds contracts
  config.py         ExamConfig.from_env
  domain/           Exam, Paper, Participant, Submission, Lifecycle, RetentionPolicy, ... (pure)
  application/      ports.py (role Protocols), one use case per file, ExamServices bundle
  infrastructure/   Mongo adapters per role, codec, QStash scheduler
  api/              exams, paper, participants, work, results routers + schemas
  tests/            Harness-based API tests, domain tests, fakes.py
```

Dependencies point inward: `api -> application -> domain`;
`infrastructure -> application` (implements ports). `module.py` hands each
use case only the store roles it calls; the `ExamStores` bundle
(`codeleaf/services/exam/application/stores.py`) never reaches a use case.
One Mongo collection serves several roles: the exam document backs seven
ports through small adapters sharing `ExamCollection`.

```mermaid
classDiagram
    direction LR
    class ExamReader {
        <<interface>>
        +get(room_id) Exam
        +exists(room_id) bool
    }
    class ExamTransitions {
        <<interface>>
        +start(room_id, started_at, auto, clear_schedule, from_statuses) bool
        +end(room_id, ended_at, reason, from_statuses) bool
        +set_locked(room_id, locked, allowed_statuses) bool
    }
    class ExamEditor {
        <<interface>>
        +insert(exam, expire_at) bool
        +save_paper(room_id, paper, unconfirm_schedule, allowed_statuses) bool
    }
    class ParticipantLookup {
        <<interface>>
        +get(room_id, student_id) Participant
    }
    class StandingWriter {
        <<interface>>
        +set_standing(room_id, student_id, standing)
    }
    class SubmissionRepository {
        <<interface>>
        +save_draft(...)
        +record_grade(...)
        +for_student(room_id, student_id) list
    }
    class TimerScheduler {
        <<interface>>
        +configured bool
        +publish(room_id, deadline, delay_seconds) str
    }
    class ViolationCounter {
        <<interface>>
        +counts_for(room_id, student_ids) dict
    }
    class AnswerGrader {
        <<interface contract>>
        +grade(question, answer, datasets, options) GradeResult
    }

    class ExamCollection
    class MongoExamReader
    class MongoExamTransitions
    class MongoExamEditor
    class MongoParticipantLookup
    class MongoStandingWriter
    class MongoSubmissionRepository
    class QStashTimerScheduler
    class NullTimerScheduler
    class LedgerViolationCounter
    class GradingService

    MongoExamReader --|> ExamCollection
    MongoExamTransitions --|> ExamCollection
    MongoExamEditor --|> ExamCollection
    MongoExamReader ..|> ExamReader
    MongoExamTransitions ..|> ExamTransitions
    MongoExamEditor ..|> ExamEditor
    MongoParticipantLookup ..|> ParticipantLookup
    MongoStandingWriter ..|> StandingWriter
    MongoSubmissionRepository ..|> SubmissionRepository
    QStashTimerScheduler ..|> TimerScheduler
    NullTimerScheduler ..|> TimerScheduler
    LedgerViolationCounter ..|> ViolationCounter
    GradingService ..|> AnswerGrader

    class ExamLifecycle {
        +current(room_id) Exam
        +start(room_id, principal)
        +end(room_id, principal)
        +force_end(room_id)
    }
    class Submissions {
        +submit(room_id, principal, command)
    }
    class GradingJob {
        +grade(job) dict
    }
    class ExamTimer
    class Lifecycle {
        <<domain>>
        +next(status, event)
        +sources(event)
        +permitted(operation)
        +require(status, operation)
    }

    ExamLifecycle --> ExamReader
    ExamLifecycle --> ExamTransitions
    ExamLifecycle --> ExamTimer
    ExamLifecycle ..> Lifecycle
    ExamTimer --> TimerScheduler
    Submissions --> SubmissionRepository
    GradingJob --> ExamReader
    GradingJob --> ParticipantLookup
    GradingJob --> StandingWriter
    GradingJob --> SubmissionRepository
    GradingJob --> AnswerGrader
```

Files: ports in `codeleaf/services/exam/application/ports.py`; adapters in
`codeleaf/services/exam/infrastructure/mongo_exams.py`,
`mongo_participants.py`, `mongo_room_data.py`, `qstash.py`, assembled by
`build_mongo_stores` in `mongo_stores.py`; `GradingService` lives in the
grading service (`codeleaf/services/grading/application/grader.py`) and exam
sees it only through the `Grader` contract.

Contract adapters going out: `ExamDirectoryAdapter`
(`codeleaf/services/exam/application/directory.py`) implements
`ExamDirectory`; `ExamAdminAdapter` (`codeleaf/services/exam/application/admin.py`)
implements `ExamAdmin`; `ExamOperatorDesk`
(`codeleaf/services/exam/application/operator_desk.py`) implements
`ExamOperations` through the mentor's own use cases.

## 10. State machines

### 10.1 Exam lifecycle

From the transition table in `codeleaf/services/exam/domain/lifecycle.py`.
Each transition is applied as a conditional update on `Lifecycle.sources(event)`,
so it happens exactly once even when instances race.

```mermaid
stateDiagram-v2
    [*] --> waiting : created (ExamAuthoring)
    waiting --> live : START (mentor)
    waiting --> live : AUTO_START (confirmed schedule due)
    waiting --> ended : END (mentor)
    waiting --> ended : FORCE_END (operator)
    live --> ended : END (mentor)
    live --> ended : TIMER_END (time limit plus grace)
    live --> ended : FORCE_END (operator)
    ended --> [*] : purged or TTL expiry
```

`AUTO_START` and `TIMER_END` are applied by `ExamLifecycle.current` on every
read, and the QStash webhook (`TimerWebhook`) triggers the read on time when
configured. Ending also locks the exam. Operations are gated by the
permission table:

| Operation | waiting | live | ended |
|---|---|---|---|
| edit settings, paper, datasets; lock | yes | yes | no |
| schedule, discard | yes | no | no |
| submit, run, query | no | yes | no |

### 10.2 Job states

From `JobState` (`codeleaf/contracts/jobs.py`) and the conditional updates in
`codeleaf/services/jobs/infrastructure/mongo_repository.py` (one adapter per
port: `MongoJobStore`, `MongoJobStats`, `MongoJobAdmin`, sharing one lazily
indexed `JobsCollection`) and `codeleaf/services/jobs/application/runner.py`.

```mermaid
stateDiagram-v2
    [*] --> queued : submit (insert)
    [*] --> failed : unknown kind (stored already failed)
    queued --> running : claim (availableAt reached, slot free)
    queued --> superseded : newer job in the same supersede scope
    queued --> failed : operator cancel (JOB_CANCELLED)
    running --> running : lease renewed, or re-claimed after the lease expired
    running --> done : handler returned
    running --> failed : JobRejected or AppError, attempts exhausted, result too large
    running --> queued : transient crash (backoff) or serial key busy (attempt refunded)
    failed --> queued : operator retry
    superseded --> queued : operator retry
    done --> [*] : TTL 3 days
    failed --> [*] : TTL 3 days
    superseded --> [*] : TTL 3 days
```

## 11. Design-pattern catalogue

| Pattern | Where (real paths) | Why |
|---|---|---|
| Strategy / Registry | `codeleaf/services/execution/application/registry.py` (`RunnerRegistry` of `LanguageRunner`), `codeleaf/services/execution/application/prechecks.py`, `codeleaf/services/grading/application/registry.py` with `codeleaf/services/grading/application/strategies/`, `codeleaf/services/mongo_playground/application/operations/registry.py`, `codeleaf/services/assistant/application/providers.py`, `codeleaf/services/identity/infrastructure/password_hashing.py`, `codeleaf/common/load.py` (`LoadPolicy`) | A new language, question type, query method, AI provider, hash scheme, file source or renderer is one registration; callers never branch. |
| Chain of Responsibility | `codeleaf/services/assistant/application/fallback.py` (`FallbackChain`), `codeleaf/services/mongo_playground/domain/policies.py` (`PolicyChain`), `codeleaf/services/sql_playground/domain/validation.py` (`StatementRule`), `codeleaf/services/execution/infrastructure/sandbox/java/runner.py` (OpenJDK then TeaVM), `codeleaf/services/web/application/resolvers.py` | Ordered handlers that may answer, pass or veto; new rules are new links. |
| State | `codeleaf/services/exam/domain/lifecycle.py` | Status rules live in one table instead of scattered checks. |
| Observer | `codeleaf/common/events.py`, `codeleaf/contracts/events.py` | Publishers do not know subscribers; services and features stay decoupled. |
| Repository | `codeleaf/services/exam/infrastructure/mongo_room_data.py`, `codeleaf/services/jobs/infrastructure/mongo_repository.py`, `codeleaf/services/media/infrastructure/mongo_items.py` | Use cases depend on collection-shaped ports, not on pymongo. Ports stay role-sized (`JobStore` / `JobStatsReader` / `JobAdminStore`; `SandboxCollection` composed of `CollectionReader`, `CollectionWriter`, `CollectionAtomics`, `CollectionAdmin`). |
| Command table | `codeleaf/services/execution/infrastructure/sandbox/java/protocol.py` (`BatchSession._HANDLERS`), `codeleaf/services/execution/infrastructure/sandbox/java/teavm_worker.py` (`COMPILE_FAILURES`) | A message kind, button action or file type maps to its handler through one table; a new one is one entry, never another `else if`. |
| Adapter | `codeleaf/services/exam/application/directory.py`, `codeleaf/services/exam/application/query_runtime.py`, `codeleaf/services/exam/application/violations.py`, `codeleaf/services/analytics/infrastructure/background.py` | Translate between a contract or library and the shape a client needs. |
| Facade | `codeleaf/common/ratelimit.py` (`RateLimiter`), `codeleaf/services/grading/application/grader.py` (`GradingService`) | One simple entry point over several collaborators. |
| Factory | `codeleaf/services/exam/infrastructure/mongo_stores.py`, `codeleaf/services/notification/infrastructure/transports/factory.py`, `_store` in `codeleaf/services/analytics/module.py` | Choose and build implementations from configuration in one place. |
| Null Object | `NullTimerScheduler` in `codeleaf/services/exam/infrastructure/qstash.py`, `codeleaf/services/exam/application/violations.py`, `MediaResolver` in `codeleaf/services/exam/application/queries.py` | Optional collaborators degrade quietly; callers never null-check. |
| Command | `SubmitCommand` in `codeleaf/services/exam/application/submissions.py`, `RunCommand` in `codeleaf/services/execution/application/runs.py`, `JobSpec` in `codeleaf/contracts/jobs.py` | Requests as values: queued, stored, retried, listed in menus. |
| Composition Root / DI | `codeleaf/app/factory.py`, every `codeleaf/services/*/module.py`, `codeleaf/common/kernel/container.py` | Implementations are chosen in exactly one place per scope; everything else receives dependencies. |
| Template Method | `start` hook in `codeleaf/common/kernel/module.py`, `codeleaf/services/admin/application/audit.py`, `codeleaf/services/grading/application/strategies/queries.py` | Shared skeleton, varying steps. |
| Plug-in / Microkernel | `codeleaf/common/kernel/loader.py` | Services and features are switched on or off without code changes. |

## 12. SOLID in practice

**Single responsibility.** One use case per file in each service's
`application/` (exam has `lifecycle.py`, `submissions.py`, `grading.py`,
`moderation.py`, ...). Routers only translate HTTP. Each platform concern is
its own middleware.

**Open/closed.** Extension is by registration: a new language is a
`LanguageRunner` in `RunnerRegistry`, a new question type a `QuestionGrader`
in `QuestionGraderRegistry`, a new job kind a `JobHandlerRegistry.register`
call, and a new Mongo method an operation in the operations registry. Message kinds dispatch
through tables (`ClaimState` handlers in the idempotency middleware).

**Liskov substitution.** Every adapter honours its port: the memory and
Mongo bucket stores in `codeleaf/common/ratelimit.py`, `NullTimerScheduler`
and `QStashTimerScheduler`, `DocumentBlobStore` and `GridFsBlobStore` in
media, and the three workspace `FileSource`s are interchangeable under the
same tests.

**Interface segregation.** Contracts are role-sized (`ExamDirectory` for
readers, `ExamAdmin` for operators; `AnswerGrader` and `SandboxRunner` inside
`Grader`). Exam's ports split one collection into `ExamReader`,
`ExamTransitions`, `ExamEditor`, `SeatLedger`, and so on. Features see
`ctx.services` and `ctx.features` as read-only catalogs.

**Dependency inversion.** Use cases take ports and contracts through their
constructors; `module.py` is the only place that picks implementations, and
optional collaborators arrive as `container.lazy(...)` getters. Time is
injected (`ctx.clock`, `FrozenClock` in tests). In the browser, presenters
receive API clients and the `UiPort`, and `FeatureRegistry` receives its
stylesheet loader.

## 13. Checklists

### Adding a backend service

1. Create `codeleaf/services/<name>/` with `__init__.py`, `config.py`,
   `module.py`, `domain/`, `application/` (with `ports.py`),
   `infrastructure/`, `api/` (`schemas.py`, `router.py`) and `tests/`.
   `codeleaf/services/analytics` is the smallest reference.
2. If other services must call it, add a Protocol and DTOs to
   `codeleaf/contracts/<name>.py`; if it announces facts, add frozen
   dataclasses to `codeleaf/contracts/events.py`.
3. `config.py`: a frozen dataclass with `from_env(env)`; database name
   `codeleaf_<name>` overridable from the environment.
4. Domain: pure Python, no I/O; raise `AppError` subclasses.
5. Application: one use case per class, depending on ports and contracts only.
6. Infrastructure: adapters for the ports; indexes via `LazyIndexes` or
   `ensure_index`; TTL with `expireAt` where data expires.
7. API: `build_router(...)` taking only the use cases it calls; schemas
   extend `ApiModel` (camelCase); writes go under `/api/v1/<area>`; follow
   `docs/api-guidelines.md`.
8. `module.py`: set `name`, `provides`, `requires`, `optional`; build objects
   and `ctx.container.provide(...)` in `register`; define rate rules with
   `ctx.rate_limiter.define`; return routers; in `start`, subscribe to events
   and register plug-ins or job handlers.
9. Add the name to `DEFAULT_SERVICES` in `codeleaf/app/factory.py`.
10. Tests with `Harness(services=[...])` and `fakes_module` for contracts;
    run `python -m pytest codeleaf -p no:cacheprovider -q -o addopts=""`.
11. Never import another service; never read another service's database.
12. Update the service table in `docs/architecture.md` and section 2 here.

### Keeping an original frontend call working

1. The original page calls an `/api/...` route. Add or extend the route in the
   matching `codeleaf/services/classic_api/routes/<area>.py`.
2. Call the `/api/v1` endpoint with `V1Gateway(request).call(...)`, and rebuild
   the original response shape with `classic_json` / `classic_error`. A route
   that streams stages uses `classic_stream(...)`. Do not put business rules here.
3. If `/api/v1` lacks what the page needs, add it to the owning service first.
4. Add a test under `codeleaf/services/classic_api/tests/`. After a change in
   `web/`, rebuild `public/` with `python scripts/build_web.py build`.
