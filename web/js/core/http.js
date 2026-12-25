/**
 * The one HTTP client every API module uses.
 *
 * It speaks the platform's conventions (docs/api-guidelines.md):
 *  - errors arrive as {"error": {code, message, details}} and are thrown as ApiError;
 *  - writes carry an Idempotency-Key, reused on retries so an action happens once;
 *  - 202 {"job": {...}} responses are followed via GET /api/v1/jobs/{id};
 *  - with `stream: true` the request asks for NDJSON progress and reports it.
 *
 * Cross-cutting reactions are broadcast on the event bus instead of being
 * handled here: "http:unauthorized" (401) and "http:rate-limited" (429).
 *
 * Pattern: Facade over injected collaborators in ./http/ — RetryPolicy
 * (Strategy), JobPoller, the NDJSON progress reader, and ApiError.fromEnvelope
 * (Factory Method). The public get/post/put/patch/delete/request API is stable.
 */
import { APP_EVENTS } from '../contracts/events.js';
import { ApiError, networkError } from './http/api-error.js';
import { JobPoller } from './http/job-poller.js';
import { readProgressStream } from './http/progress-stream.js';
import { RetryPolicy } from './http/retry-policy.js';
import { NDJSON, encodeBody, parseBody, sleep, withQuery } from './http/support.js';

export { ApiError };

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const newIdempotencyKey = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export class HttpClient {
  #events;
  #fetch;
  #retry;
  #jobs;

  /**
   * @param {object} [options]
   * @param {{emit: Function}} [options.events]
   * @param {typeof fetch} [options.fetchImpl]
   * @param {RetryPolicy} [options.retryPolicy]
   * @param {JobPoller} [options.jobPoller]
   */
  constructor({
    events, fetchImpl = globalThis.fetch.bind(globalThis),
    retryPolicy = new RetryPolicy(), jobPoller = new JobPoller({ fetchImpl }),
  } = {}) {
    this.#events = events;
    this.#fetch = fetchImpl;
    this.#retry = retryPolicy;
    this.#jobs = jobPoller;
  }

  get(path, options = {}) { return this.request('GET', path, options); }
  post(path, body, options = {}) { return this.request('POST', path, { ...options, body }); }
  put(path, body, options = {}) { return this.request('PUT', path, { ...options, body }); }
  patch(path, body, options = {}) { return this.request('PATCH', path, { ...options, body }); }
  delete(path, options = {}) { return this.request('DELETE', path, options); }

  /**
   * @param {string} method
   * @param {string} path            e.g. "/api/v1/exams/123"
   * @param {object} [options]
   * @param {*}      [options.body]  object (JSON), FormData, Blob or ArrayBuffer
   * @param {object} [options.query] query parameters (undefined/null skipped)
   * @param {string} [options.idempotencyKey]  share a key across calls (e.g. a submission)
   * @param {boolean}[options.stream] request NDJSON progress
   * @param {(event) => void} [options.onProgress]
   * @param {AbortSignal} [options.signal]
   * @param {boolean} [options.keepalive]  let the request outlive the page (e.g. leave on tab close)
   * @param {'json'|'blob'|'response'} [options.as]
   */
  async request(method, path, options = {}) {
    const { body, query, signal, keepalive = false, stream = false, onProgress, as = 'json' } = options;
    const headers = new Headers(options.headers ?? {});
    headers.set('Accept', stream ? NDJSON : 'application/json');
    const { payload, contentType } = encodeBody(body);
    if (contentType) headers.set('Content-Type', contentType);
    if (WRITE_METHODS.has(method) && !headers.has('Idempotency-Key')) {
      headers.set('Idempotency-Key', options.idempotencyKey ?? newIdempotencyKey());
    }

    const init = { method, headers, body: payload, signal, keepalive, credentials: 'same-origin' };
    const response = await this.#send(withQuery(path, query), init);
    if (as === 'response') return response;
    if (stream && (response.headers.get('Content-Type') ?? '').includes(NDJSON)) {
      const { status, body: result } = await readProgressStream(response, onProgress);
      return this.#handle(status, result, response.headers, { signal, onProgress });
    }
    if (as === 'blob' && response.ok) return response.blob();
    return this.#handle(response.status, await parseBody(response), response.headers, { signal, onProgress });
  }

  /** Fetch with safe retries: network failures and "still in progress" (409). */
  async #send(url, init) {
    for (let attempt = 0; ; attempt += 1) {
      let response;
      try {
        response = await this.#fetch(url, init);
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        const delay = this.#retry.canRetryNetwork(init) ? this.#retry.networkDelay(attempt) : null;
        if (delay === null) throw networkError();
        await sleep(delay, init.signal);
        continue;
      }
      const delay = response.status === 409 ? this.#retry.inProgressDelay(attempt) : null;
      if (delay !== null && await isInProgress(response)) {
        await sleep(delay, init.signal);
        continue;
      }
      return response;
    }
  }

  async #handle(status, body, headers, { signal, onProgress }) {
    if (status === 202 && body?.job?.id) {
      const result = await this.#jobs.poll(body.job, { signal, onProgress });
      return this.#handle(result.status, result.body, result.headers, { signal, onProgress });
    }
    if (status >= 200 && status < 300) return body;
    const apiError = ApiError.fromEnvelope(status, body, headers);
    if (status === 401) this.#events?.emit(APP_EVENTS.HTTP_UNAUTHORIZED, apiError);
    if (status === 429) this.#events?.emit(APP_EVENTS.HTTP_RATE_LIMITED, apiError);
    throw apiError;
  }
}

async function isInProgress(response) {
  const peek = await response.clone().json().catch(() => null);
  return peek?.error?.code === 'IDEMPOTENCY_IN_PROGRESS';
}
