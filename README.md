# CodeLeaf - MongoDB Web Portal 🚀

> **A multilingual coding, assessment, examination, and collaboration platform for developers, mentors, and students.**

[![Python](https://img.shields.io/badge/Python-3.11+-blue.svg)](https://python.org)
[![Flask](https://img.shields.io/badge/Flask-API-green.svg)](https://flask.palletsprojects.com/)
[![Vercel](https://img.shields.io/badge/Vercel-Serverless-black.svg)](https://vercel.com/)
[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

---

## ✨ Features

- **Multilingual Coding Workspace**: Edit and execute MongoDB, SQL, Python, C, C++, and Java with CodeMirror-based tooling.
- **AI Coding Assistance**: Review the full active file, explain issues, suggest corrections, and optionally apply safe changes.
- **Proctored Examination Environment**: Prevent external copy-pasting, track full-screen exits, grade submissions, and manage question papers.
- **Mentor Real-time Dashboard**: Live view of participant leaderboards, violations, kicked users, and active submissions.
- **Coding Meetings**: Collaborate through meeting rooms, chat, reactions, workspace sharing, and editor-follow mode.
- **Robust Multi-line Copy-Paste Enforcement**: Intelligently allows copying within the application editor but heavily restricts and reports external pastes.
- **Single Page Application (SPA)**: Custom-built lightweight vanilla JavaScript framework avoiding heavy frontend dependencies.
- **Database Practice Sandboxes**: Run MongoDB queries and SQL against bundled `elite`, `users`, `orders`, `inventory`, and `shipments` datasets with schema inspection and formatted output.
- **Excel Results Export**: Mentors can export the leaderboard to an `.xlsx` sheet for official records.

### Code execution

All code runs on the server. Nothing executes in the browser, and exam
grading never accepts results computed by the browser.

Every Python, C, C++ and Java request follows one chain
(`CompilerService.execute_batch`):

1. **Built-in runtime inside the Vercel function** (`services/compiler/sandbox`)
   - Python: CPython 3.14 (WASI build) under wasmtime
   - C / C++: Clang 22 + wasm-ld (WebAssembly) under wasmtime; the compiled
     program also runs under wasmtime
   - Java: a real OpenJDK (Temurin LTS, trimmed with jlink during the build) in
     warm server JVMs: javac compiles in memory and test cases run in the warm
     JVM with a fresh class loader each. A bytecode verifier rejects programs
     that reference network, file, process, reflection, class-loader, native
     or deserialization APIs (they are rejected). Where the host allows it
     (not on Vercel, which refuses seccomp), a seccomp filter is added too
No code is ever sent to an external execution service (Piston and Paiza
were removed). A program that needs something the built-in runtime lacks —
third-party Python packages (`numpy`, `pandas`, …), missing C/C++ headers,
C++ exceptions and threads, or Java APIs it does not provide — gets a clear
error explaining what is unsupported. Syntax errors, exceptions, wrong output
and time limits are reported directly.

Each batch is compiled once and run for every input. Programs get no
network, see no host files or environment variables, and are limited in
time, memory and output. Java runs in a child process that is killed when a
test case exceeds its time limit. The runtime files are in `runtimes/`; see
`runtimes/README.md` for sources and licenses.

| Variable | Default | Purpose |
|---|---|---|
| `CODELEAF_SANDBOX` | `1` | `0` turns code execution off |
| `CODELEAF_SANDBOX_PREWARM` | `auto` | runtimes to prepare at startup: `auto` (Python, plus Clang when precompiled), `python`, `c`, `all`, `none` |
| `CODE_EXECUTION_TIMEOUT_SECONDS` | `10` | wall time per test case |
| `CODE_COMPILE_TIMEOUT_SECONDS` | `25` | compile + link budget |
| `CODE_BATCH_BUDGET_SECONDS` | `35` | built-in runtime time per request; later test cases are not started |
| `CODELEAF_JAVA_SERVERS` | `2` | warm Java server JVMs per instance |
| `CODELEAF_JAVA_ENGINE` | `auto` | `teavm` forces the WebAssembly Java runtime |
| `CODELEAF_PYTHON_WARMUP_WAIT_SECONDS` | `20` | how long a request waits for a cold Python runtime |
| `CODELEAF_CLANG_WARMUP_WAIT_SECONDS` | `8` | how long a request waits for a cold Clang runtime |
| `CODE_EXECUTION_OUTPUT_LIMIT_BYTES` | `1048576` | stdout+stderr cap per run |

The Vercel build runs `scripts/precompile_runtimes.py` (`buildCommand` in
`vercel.json`), which compiles the CPython, Clang and wasm-ld WebAssembly for
the Linux x86-64 functions and ships them in `runtimes/precompiled/`. A cold
instance then only memory-maps them instead of spending up to a minute of CPU
compiling Clang. If an artifact is missing or unusable on a host, that
instance compiles the module in a background thread; until it is ready,
requests are asked to run again shortly, and the progress bar says so.

`GET /api/sandbox/health` (public; constant probe programs only) reports, per
language, whether the built-in runtime works on that instance, how long it took,
which Java engine ran, and the result of a Java sandbox self-test. Add
`?wait=1` to let it wait for a runtime that is still being prepared.

For local development without npm, install PythonMonkey with
`pip install --no-deps pythonmonkey==1.5.1 aiohttp`.

Workspace `.js` files execute in an isolated QuickJS context inside the Vercel
Python API; they never call an external service. The context exposes `console`,
`readline()`, and `prompt()`, with execution-time, memory, input, and output
limits. It does not provide Node.js APIs such as `process`, `require`, or
network access. `.js` files containing Mongo shell `db.collection` calls
continue to run as MongoDB queries; use `.mongo` or `.mongodb` for explicit
MongoDB query files.

CloudAMQP is used for queued playground SQL/MongoDB execution only:

```text
CLOUDAMQP_URL=amqps://user:password@host/vhost
EXECUTION_QUEUE_ENABLED=1
EXECUTION_QUEUE_WAIT_SECONDS=25
EXECUTION_WORKER_PREFETCH=1
```

When database query queues are enabled, start the queue worker from the
repository root with:

```bash
python -m services.execution.worker
```

The queue worker must run as a long-lived service outside Vercel. Configure
`CLOUDAMQP_URL`, `MONGO_URI`, and `EXECUTION_JOB_COLLECTION` on the API and
worker. Compiled code does not need this worker or its heartbeat.

The admin overview reports recent queue-worker heartbeats; queued playground
request timeouts include persisted job status and worker visibility. Exam
execution does not depend on that queue or its heartbeat.

Build and run the database-query worker image with:

```bash
docker build -f Dockerfile.worker -t codeleaf-execution-worker .
docker run --restart unless-stopped \
  -e CLOUDAMQP_URL \
  -e MONGO_URI \
  codeleaf-execution-worker
```

---

### Exam rooms at scale

An exam room holds up to `EXAM_MAX_STUDENTS` students (default 5000). Room
settings live in one `rooms` document; each student is a separate document in
`room_members` (participant record, score, submissions, kick reason), indexed
by room and score, so no room document grows with the class size and every
per-student request is a single indexed read. Seats are taken atomically, so
concurrent joins never exceed the capacity; a returning student keeps their
seat. Rooms created before this layout are migrated automatically on first
access.

- The leaderboard is built with one projected query (submitted code is never
  loaded) and cached for 2 s per instance. Ranking: higher score first, ties
  broken by whoever reached the score first, competition ranks (1, 2, 2, 4).
- `GET /api/exam/room/<id>/leaderboard` is paged: `limit` (max 1000),
  `offset`, `sort=score|roll` (natural roll order, e.g. 21A2 before 21A10)
  and `q` (name or roll number). Responses include `total`.
- The mentor table renders one page with search and paging; Excel export
  walks every page. Participant panels list the latest 200 arrivals and show
  the real total.
- Students poll every 3 s in rooms of up to 300, rising to 15 s at 5000, with
  jitter, to keep request volume within serverless limits.

| Variable | Default | Purpose |
|---|---|---|
| `EXAM_MAX_STUDENTS` | `5000` | seats per exam room |
| `EXAM_MEMBERS_COLLECTION` | `room_members` | per-student collection |

### Timed exams end on time (Upstash QStash)

A Vercel function runs only while it answers a request, so the server books
a wake-up call with [QStash](https://upstash.com/docs/qstash) instead of a
timer. When a timed exam starts, or a scheduled one is confirmed, it asks
QStash to `POST /api/exam/timer` at the deadline (end + 2 minutes). That call
ends the exam (starting it first if nobody opened it) and emails the results.

* An exam more than 6 days away is booked in 6-day hops (QStash's free plan
  holds a message for at most 7 days); each early hop books the next one.
* Changing the schedule or time limit books a new deadline; older messages
  see a different deadline and do nothing. Ending by hand makes them no-ops.
* Each call is verified against `QSTASH_CURRENT_SIGNING_KEY` /
  `QSTASH_NEXT_SIGNING_KEY`; unsigned or forged calls get 401.
* Without `QSTASH_TOKEN` nothing is booked and the first page poll after the
  deadline still ends the exam.

| Variable | Purpose |
|---|---|
| `QSTASH_URL` | QStash region endpoint (default `https://qstash.upstash.io`) |
| `QSTASH_TOKEN` | publishes the wake-up messages |
| `QSTASH_CURRENT_SIGNING_KEY` / `QSTASH_NEXT_SIGNING_KEY` | verify incoming calls |
| `PUBLIC_APP_URL` | optional; the https origin QStash calls back |

## 🏗 System Architecture

The application operates heavily on a **Stateless Serverless API Model** connected with a highly available key-value store (Redis via Upstash) for real-time exam tracking.

```mermaid
graph TD
    %% Define Client Tier
    subgraph Frontend [Client Browser]
        UI[Vanilla JS SPA]
        CM[CodeMirror Editor]
        Proctor[Proctoring Listeners]
        
        UI <--> CM
        UI <--> Proctor
    end

    %% Define Network Layer
    subgraph CDN [Vercel Edge Network]
        Static[Static Assets & Compiled HTML]
        API_GW[Vercel Serverless Gateway]
    end

    %% Define Backend Tier
    subgraph Backend [Flask Serverless API]
        Index[api/index.py]
        Exam[exam_routes.py]
        DB[database_routes.py]
        Compile[Mongo to PyMongo Engine]
        
        Index --> Exam
        Index --> DB
        DB --> Compile
    end

    %% Define Data Tier
    subgraph Data [Data Persistence]
        Redis[(Upstash Redis)]
        MemDB[(In-Memory Dataset/TestCases)]
    end

    %% Wiring
    UI <-->|HTTP GET| Static
    UI <-->|HTTP REST /api/*| API_GW
    API_GW <--> Index
    
    Exam <-->|State/Leaderboard| Redis
    Compile <-->|Execute Query| MemDB
    Proctor -.->|Violation Webhook| Exam
```

---

## 🧩 Core Services Detailed

### 1. The Frontend (SPA)
The frontend is compiled into a single massive index file (`public/index.html`) using a python bundling script (`embed_frontend.py`). It orchestrates multiple DOM namespaces without the overhead of React or Vue:
- **`panels.js`**: Controls the visibility of various overlay screens (Role selection, Exam Dashboard, Submission Panel).
- **`exam.js`**: Contains the majority of the business logic. Handles exam synchronization via HTTP polling, UI updates (DOM diffing), clipboard interception, fullscreen management, and API calls.

### 2. The Flask Backend (API)
The backend acts as an ephemeral execution layer hosted on Vercel Serverless Functions (`api/index.py`):
- **`exam_routes.py`**: Manages the life cycle of the examination rooms. Creates room tokens, authenticates users, receives code submissions, manages leaderboards, and logs proctoring violations.
- **`database_routes.py`**: Interacts with the dataset models.
- **Translation Engine**: Translates Javascript-like MongoDB syntax (e.g. `db.collection.find()`) securely into Python `pymongo` syntax in sandboxed contexts to run test cases.

### 3. Upstash Redis (State Management)
Because the Flask backend is serverless (stateless), Redis is used as the centralized source of truth:
- Tracks live `participants`.
- Manages the `leaderboard` scores and metrics.
- Logs `kicked` students in dictionary maps tracing kick reasons.
- Stores historical `submissions` for mentors to review.

### 4. Proctoring Subsystem
A combination of frontend event listeners and server-enforced room policies:
- Intercepts `paste` events and ensures clipboard text strictly matches text copied internally via CodeMirror's `getSelection()` APIs. Rejects external data.
- Persists fullscreen exits and copy/paste violations per participant; the server applies each room's configured thresholds and reports blocked status to the student.

### 5. JavaScript exams and first-use guide
- Coding questions can enable JavaScript alongside Python, C, C++, and Java. Sample runs, test generation, custom-input verification, and submission grading use the API's bounded QuickJS sandbox.
- The welcome screen includes an interactive CodeLeaf walkthrough covering the workspace, data tools, exams, meetings, and productivity features.

---

## 🚀 Quick Start (Local Development)

### Prerequisites

- Python 3.11+
- Vercel CLI (Optional but recommended for deployment testing)
- Redis Upstash URL (Environment variables)

### Setup

```bash
# Clone the repository
git clone https://github.com/prranith-swargams-projects/practice-mongodb
cd practice-mongodb

# Install dependencies
pip install -r api/requirements.txt

# Run the local vercel development server
vercel dev
```

### Build the Frontend
To bundle the frontend JavaScript, CSS, and SVG components into the deployable `index.html`:
```bash
python embed_frontend.py
```

### Deploy to Production
```bash
vercel --prod
```

### CodeLeaf AI provider configuration

CodeLeaf AI supports Groq as the fast primary provider and Gemini as a fallback. Keep API keys server-side; do not put them in frontend files or commit them.

```bash
# Groq only by default; add Gemini as a fallback with AI_PROVIDER_FALLBACKS=groq,gemini
AI_PROVIDER=auto
AI_PROVIDER_FALLBACKS=groq
GROQ_API_KEY=your-groq-api-key
# Optional; default is openai/gpt-oss-120b (llama-3.3-70b-versatile was retired by Groq)
GROQ_MODEL=openai/gpt-oss-120b

# Optional tuning for concurrent requests and slow provider responses
AI_TIMEOUT_SECONDS=30
GEMINI_MAX_CONCURRENT=2
GEMINI_MIN_INTERVAL_SECONDS=1.5
```

To use only one provider, set `AI_PROVIDER=groq` or `AI_PROVIDER=gemini`. Configure these variables in the local server environment or the Vercel project settings, then restart the server.

### Authentication configuration

CodeLeaf authentication uses email/password accounts stored in MongoDB Atlas. The implementation uses server-side session records, HttpOnly/SameSite cookies, rate limiting, audit events, and scrypt password hashes.

Copy `.env.example` for local setup, or configure the same variables in Vercel. OAuth authentication is currently disabled.

```text
AUTH_DB_NAME=codeleaf_auth
AUTH_SECRET_KEY=replace-with-a-long-random-secret
AUTH_REQUIRED=1
```

Set `AUTH_REQUIRED=1` only after `MONGO_URI` and `AUTH_SECRET_KEY` are configured. The home page and `/api/auth/*` remain public so users can sign in; application APIs are then protected by the shared session gate.

---

## 🗄 Supported Query Syntax

The application translates standard MongoDB shell syntax automatically to run securely on the server:

```javascript
db.collection.find({ status: "ACTIVE" }).sort({ count: -1 }).limit(10)

db.collection.aggregate([
  { $match: { category: "ELECTRONICS" } },
  { $group: { _id: "$brand", total: { $sum: "$price" } } }
])
```

---

## 📄 License

MIT License — see [LICENSE](LICENSE).
