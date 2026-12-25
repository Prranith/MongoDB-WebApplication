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
| 429    | `RATE_LIMITED` (`details.retryAfter`, `Retry-After` header) |
| 502    | `UPSTREAM_FAILED`                                       |
| 503    | `SERVICE_UNAVAILABLE`                                   |

`message` is safe to show to the user; never include secrets, stack traces or
raw exception text.

## Lists

```json
{"items": [...], "nextCursor": "opaque-or-null", "total": 123}
```

Query parameters: `limit` (clamped), `cursor`. Filters are plain query
parameters (`?q=`, `?status=`).

## Long-running work

Endpoints that run code or grade answers submit a job:

* finished in time → `200` with the result;
* still queued → `202` with `{"job": {"id": "...", "state": "queued", "position": 3}}`;
  the client polls `GET /api/v1/jobs/{id}` until it returns `200` (result) or an error.

With `Accept: application/x-ndjson` the same endpoints stream progress lines
(`{"type":"progress",...}`, `{"type":"heartbeat"}`) and end with
`{"type":"result","status":200,"body":{...}}`.

## Authentication and safety

* Browser sessions use the HttpOnly `codeleaf_session` cookie set by
  `POST /api/v1/auth/sessions`.
* Endpoints declare `Depends(require_user)`; there is no global path list.
* Cookie-authenticated writes from a foreign `Origin` are refused.
* Clients send `Idempotency-Key` on writes they may retry; a retry replays
  the first response.
* Webhooks (QStash timer, job drain) authenticate with signatures or a shared
  secret, never with the session cookie.
