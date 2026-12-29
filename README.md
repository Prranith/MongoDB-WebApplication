# CodeLeaf

> A coding, assessment, examination and collaboration platform for developers, mentors and students.

[![Python](https://img.shields.io/badge/Python-3.12+-blue.svg)](https://python.org)
[![FastAPI](https://img.shields.io/badge/FastAPI-API-009688.svg)](https://fastapi.tiangolo.com/)
[![Vercel](https://img.shields.io/badge/Vercel-Serverless-black.svg)](https://vercel.com/)

## Features

- **Workspace**: a browser IDE for Python, C, C++, Java, JavaScript, SQL and MongoDB, with files saved in the browser or opened straight from a local folder, previews for images, video, audio, PDF and PowerPoint, drag-and-drop and ZIP import/export, run history, search and a command palette. Every run shows the server's real stages as they happen.
- **Database playgrounds**: MongoDB shell queries and SQL against bundled practice datasets (`elite`, `users`, `orders`, `inventory`, `shipments`), schema explorers, your own uploaded collections, and an SQL notebook.
- **CodeLeaf AI**: a coding assistant that answers questions about the open file or proposes changes, shown as a diff in the editor to keep or undo one by one.
- **Proctored exams**: a paper builder (MCQ, coding with templates and hidden tests, MongoDB/SQL query questions), scheduling, a live monitor with violation tracking, automatic grading, a leaderboard, archives, result e-mails, and a "Your exams" desk for mentors.
- **Meetings**: WebRTC video calls with gallery and speaker views, screen and editor sharing, chat, reactions, hand raise and host controls; the call stays in a small window while you work.
- **Operations console** at `/admin`, laid out like an IDE: live overview of servers, clusters and traffic; managing users, exams, students, meetings and the job queue; rate limits, fixed or following the load; feature switches, maintenance mode and announcements; request log, one event stream with the audit trail, and CSV exports.

## Architecture

CodeLeaf is one deployable application made of independent, pluggable services
(a modular monolith with microservice boundaries). Each feature is a service
with its own data, API and tests; services talk only through published
contracts and domain events. The browser app mirrors this with one feature
module per service area.

```
codeleaf/            Backend (FastAPI)
  app/               Composition root: picks the enabled services, builds the ASGI app
  common/            Platform kernel: config, DI container, module loader, events, errors,
                     rate limiting, idempotency, streaming, pagination, telemetry, testing
  contracts/         Interfaces, DTOs and domain events shared between services
  services/          identity, notification, room_registry, jobs, execution, datasets,
                     mongo_playground, sql_playground, grading, exam, proctoring, media,
                     meeting, assistant, analytics, platform_controls, admin, classic_api, web
web/                 Browser app (classic scripts, no build step)
  js/                Feature scripts (exam, meeting, assistant, auth, workspace, ...)
  css/               Shared IDE look (ide.css) and one stylesheet per screen
  admin.html, admin/ Operations console
  site-pages/        Content pages
api/index.py         Vercel entry point of the single-function deployment
deploy/             One folder per Vercel project of the split deployment (generated)
runtimes/            Sandbox runtime artifacts (CPython/Clang WASM, JDK)
docs/                Architecture guide and API guidelines
```

Every service has the same layers: `domain/` (pure model), `application/`
(use cases and ports), `infrastructure/` (adapters), `api/` (schemas and router)
and `tests/`. Switch services on or off with `CODELEAF_SERVICES`; the UI of a
disabled service disappears with it.

Read [docs/architecture.md](docs/architecture.md) for the design rules and
[docs/api-guidelines.md](docs/api-guidelines.md) for the REST conventions.
[docs/design.md](docs/design.md) is the high-level and low-level design (diagrams, patterns, checklists).

### API

Versioned REST under `/api/v1`, camelCase JSON and one error envelope:

```json
{"error": {"code": "EXAM_LOCKED", "message": "This exam is not accepting new participants", "details": {}}}
```

Every write accepts an `Idempotency-Key` header. Long work (code runs, grading)
answers `200` with the result or `202 {"job": {...}}` to poll at
`GET /api/v1/jobs/{id}`, and streams NDJSON progress with
`Accept: application/x-ndjson`. Interactive docs are served at `/api/docs`
outside production.

### Code execution

All code runs on the server inside the execution service: CPython (WASI) and
Clang/WebAssembly under wasmtime, Java on a trimmed OpenJDK in warm JVMs behind
a bytecode verifier, and JavaScript in QuickJS. `scripts/precompile_runtimes.py`
prepares the runtimes during the Vercel build.

## Quick start

Prerequisites: Python 3.12+.

```bash
pip install -r requirements.txt
python run.py                     # http://127.0.0.1:8000, reloads on change
python scripts/build_web.py build # optional: the static site Vercel serves from its CDN (public/)
```

Without `MONGO_URI` every service uses an in-memory database, so nothing
persists between restarts. For local e-mail, set `MAIL_TRANSPORT=console`:
sign-up codes are printed in the server log. Python and C/C++ execution needs
the WebAssembly runtimes (`python scripts/precompile_runtimes.py`).

### Tests

```bash
pip install pytest
python -m pytest                               # backend: every service and the platform
```

## Configuration

Copy [.env.example](.env.example) and set the values in your shell or the
Vercel project settings. Production (`VERCEL` set or `APP_ENV=production`)
refuses to start without `MONGO_URI` and `CODELEAF_SECRET_KEY`. Each service
reads its own settings in `codeleaf/services/<name>/config.py`.

| Area | Variables |
|---|---|
| Data placement (optional) | `MONGO_URI_EXAM`, `MONGO_URI_JOBS`, `MONGO_URI_PLATFORM`: put those workloads on clusters of their own ([details](docs/architecture.md#data-placement)) |
| Platform | `MONGO_URI`, `CODELEAF_SECRET_KEY`, `PUBLIC_APP_URL`, `CODELEAF_SERVICES`, `CORS_ORIGINS`, `RATE_LIMITS`, `LOG_LEVEL` |
| Admin console | `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `ADMIN_ROLE` |
| E-mail | `MAIL_TRANSPORT` (`gmail_api`, `smtp`, `console`), `GMAIL_SENDER_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `SMTP_PASSWORD` |
| AI assistant | `AI_PROVIDER`, `AI_PROVIDER_FALLBACKS`, `GROQ_API_KEY`, `GEMINI_API_KEY` |
| Exam timer | `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` |
| Visitor counters | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` |
| Job queue | `JOBS_DRAIN_SECRET` |

Secrets are read from the environment only; never commit them.

## Deploy

Production runs on five Vercel projects built from this repository, one per
folder of `deploy/` (each project's Root Directory):

| Project | Serves |
|---|---|
| `codeleaf` (web, `codeleaf-org.vercel.app`) | the static site from the CDN; rewrites every other path to a backend |
| `codeleaf-core` | accounts, admin console, analytics, room numbers, `/j/<room>` and other dynamic pages |
| `codeleaf-exam` | exam rooms, proctoring, exam media and emails, grading |
| `codeleaf-engine` | code runs, Mongo/SQL playgrounds, datasets, job queue |
| `codeleaf-collab` | meetings, AI editor assistant |

Every backend runs the same app; only the traffic is split, so behaviour is
the same as on one server. [docs/architecture.md](docs/architecture.md#deployment-topology)
explains the design. The path table is `codeleaf/app/topology.py`; after
changing it run `python scripts/deploy_layout.py write` (a test fails until you do).

Push to `main` and every project deploys from it. A project skips the build
when the push changed nothing it ships (`deploy/<project>/ignore.sh`).
Backends need the production variables above. Set or rotate a secret on all
of them at once with `python scripts/vercel_env.py set NAME` (`missing` lists
gaps). The root `vercel.json` still describes the single-function deployment:
setting the web project's Root Directory back to the repository root (and
its framework to Python) restores it.

## License

MIT
