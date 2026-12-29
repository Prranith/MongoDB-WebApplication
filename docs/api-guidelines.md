# CodeLeaf HTTP API guidelines

All endpoints live under `/api/v1/<service-area>/...`. OpenAPI docs are served
at `/api/docs` outside production.

## Resources and methods

* Plural nouns for collections, ids in the path: `/api/v1/exams/{examId}/participants/{studentId}`.
* `GET` reads (never changes state), `POST` creates or performs an action,
  `PUT` replaces, `PATCH` partially updates, `DELETE` removes.
* Actions that are not CRUD are sub-resources with a verb-like noun:
  `POST /api/v1/exams/{id}/start`, `POST /api/v1/meetings/{id}/end`.
* Path ids are canonical: room numbers are accepted with spaces/dashes and
  normalised (`codeleaf.contracts.room_ids.normalize`).

## Bodies

* JSON in and out, **camelCase** field names (inherit `ApiModel`).
* Success returns the resource itself (no `{"status": "ok"}` wrapper).
* Creation returns `201` with the created resource. Actions with nothing to
  return use `204`.
* Timestamps are ISO-8601 UTC strings (`2026-01-31T09:00:00Z`).

## Errors

Every error, from every service, has the same shape:

```json
{"error": {"code": "NOT_FOUND", "message": "Exam not found", "details": {}}}
```

| Status | Typical `code`                                          |
|--------|---------------------------------------------------------|
| 401    | `AUTH_REQUIRED`                                         |
| 403    | `FORBIDDEN`, `ORIGIN_REJECTED`, or a domain code (`PARTICIPANT_REMOVED`) |
| 404    | `NOT_FOUND`                                             |
| 409    | `CONFLICT` or a domain code (`EXAM_SCHEDULED`, `IDEMPOTENCY_IN_PROGRESS`) |
| 413    | `PAYLOAD_TOO_LARGE`                                     |
| 422    | `VALIDATION_FAILED` (`details.fields`), `IDEMPOTENCY_KEY_REUSED` |
| 429    | `RATE_LIMITED` (see [Limits and pauses](#limits-and-pauses)) |
| 502    | `UPSTREAM_FAILED`                                       |
| 503    | `SERVICE_UNAVAILABLE`, `FEATURE_DISABLED`, or a domain code (`AI_BUSY`) |

`message` is safe to show to the user; never include secrets, stack traces or
raw exception text.

The browser app's original `/api/...` routes send the same facts flat, with
the details beside the code: `{"error": "Exam not found", "code": "NOT_FOUND"}`.

### Limits and pauses

A `429` says how long to wait. `details.retryAfter` is in seconds, and the
`Retry-After` header is the same value rounded up:

```json
{"error": {"code": "RATE_LIMITED", "message": "...", "details": {
  "retryAfter": 5.2, "rule": "execution.run", "limit": {"burst": 4, "every": 7.5},
  "level": "busy", "tightened": true}}}
```

`limit` is the limit in force now: `burst` requests at once, then one every
`every` seconds. `level` (`quiet`, `normal`, `busy`, `very_busy`) and
`tightened` (the load made the limit stricter) appear only on rules that
follow the load.

A `503` with `FEATURE_DISABLED` means an administrator paused the feature.
`message` is their text, and `details.feature` names the switch, or is
`maintenance` for the whole platform:

```json
{"error": {"code": "FEATURE_DISABLED", "message": "...", "details": {"feature": "code_runs"}}}
```

## Lists

```json
{"items": [...], "nextCursor": "opaque-or-null", "total": 123}
```

Query parameters: `limit` (clamped), `cursor`. Filters are plain query
parameters (`?q=`, `?status=`).

## Long-running work

Endpoints that run code or grade answers submit a job:

* finished in time → `200` with the result;
* still queued → `202` with
  `{"job": {"id": "...", "state": "queued", "position": 3, "estimatedWaitSeconds": 7}}`;
  the client polls `GET /api/v1/jobs/{id}` until it returns `200` (result) or an error.
  `position` is the number of jobs ahead. The estimate is an average, is worked out
  again on every poll, and is left out when unknown.

With `Accept: application/x-ndjson` the same endpoints, the Mongo and SQL
queries and assistant turns stream their stages as they happen:

```
{"type":"progress","percent":18,"label":"Compiling main.cpp","detail":"...","stage":"compile","elapsedMs":240}
{"type":"heartbeat"}
{"type":"result","status":200,"body":{...}}
```

* `stage` is a fixed word (`queue`, `validate`, `prepare`, `compile`, `link`,
  `load`, `run`, `done`, `error`, ...); `label` and `detail` are for people.
  `scope` is added when the work has parts (`Your code`, `Reference solution`).
* Report only steps that really happen, with `progress.report(...)`.
* The last line is always `result`, with the status and body the JSON answer
  would have. A request refused before the work starts (`422`, `429`, `503`)
  is plain JSON with its own status, so check the content type.
* On the original `/api/...` routes the last line is
  `{"type":"result","httpStatus":200,"data":{...}}`.

## Authentication and safety

* Browser sessions use the HttpOnly `codeleaf_session` cookie set by
  `POST /api/v1/auth/sessions`.
* Endpoints declare `Depends(require_user)`; there is no global path list.
* Cookie-authenticated writes from a foreign `Origin` are refused.
* Clients send `Idempotency-Key` on writes they may retry; a retry replays
  the first response.
* Webhooks (QStash timer, job drain) authenticate with signatures or a shared
  secret, never with the session cookie.
