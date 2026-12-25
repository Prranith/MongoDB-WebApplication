/**
 * The admin console API (/api/v1/admin): one method per endpoint.
 *
 * Built on the shared HttpClient (error envelope -> ApiError, Idempotency-Key
 * on writes, safe retries). Adds what only the console needs:
 *  - the session's CSRF token on every write (X-CSRF-Token), refreshed and
 *    retried once if the server rejects it (e.g. after signing in elsewhere);
 *  - one "signed out" callback for any 401 except a failed sign-in.
 */
import { ApiError, HttpClient, newIdempotencyKey } from '../../js/core/http.js';

export const BASE = '/api/v1/admin';
export const CSRF_HEADER = 'X-CSRF-Token';

const enc = encodeURIComponent;

/**
 * @typedef {object} AdminSession
 * @property {{email: string, role: string}} admin
 * @property {string} csrfToken
 * @property {string} expiresAt
 */

/** Roles that may change state (the server enforces this; the UI only hides buttons). */
export const OPERATOR_ROLES = new Set(['super_admin', 'operations_admin']);

export class AdminApi {
  #http;
  #csrf = '';
  #onUnauthorized;

  /**
   * @param {object} [options]
   * @param {HttpClient} [options.http]
   * @param {(error: ApiError) => void} [options.onUnauthorized] called when the session is gone
   */
  constructor({ http = new HttpClient(), onUnauthorized = () => {} } = {}) {
    this.#http = http;
    this.#onUnauthorized = onUnauthorized;
  }

  /** The CSRF token of the current session ('' when signed out). */
  get csrfToken() {
    return this.#csrf;
  }

  // Auth -----------------------------------------------------------------
  /** Sign in; stores the CSRF token. @returns {Promise<AdminSession>} */
  async signIn(email, password) {
    const session = await this.#http.post(`${BASE}/auth/sessions`, { email, password });
    this.#csrf = session?.csrfToken ?? '';
    return session;
  }

  /** The signed-in administrator (+ CSRF token), or throws 401. @returns {Promise<AdminSession>} */
  async session(options = {}) {
    const session = await this.#read(`${BASE}/auth/session`, {}, options);
    this.#csrf = session?.csrfToken ?? '';
    return session;
  }

  /** Sign out; the token is forgotten even when the request fails. */
  async signOut() {
    try {
      await this.#write('DELETE', `${BASE}/auth/sessions/current`);
    } finally {
      this.#csrf = '';
    }
  }

  // Dashboard ------------------------------------------------------------
  /** Live counts, jobs, requests (with a timeline), rate limits, instances. @param {{window?: number}} [query] */
  overview(query = {}, options = {}) { return this.#read(`${BASE}/overview`, query, options); }
  /** This process and every warm instance: CPU, memory, uptime, requests served. */
  instances(options = {}) { return this.#read(`${BASE}/instances`, {}, options); }

  // Users ----------------------------------------------------------------
  /** @param {{q?: string, status?: string, cursor?: string, limit?: number}} [query] */
  users(query = {}, options = {}) { return this.#read(`${BASE}/users`, query, options); }
  user(id, options = {}) { return this.#read(`${BASE}/users/${enc(id)}`, {}, options); }
  revokeUserSessions(id) { return this.#write('POST', `${BASE}/users/${enc(id)}/sessions/revoke`); }
  /** @param {'active'|'suspended'} status */
  setUserStatus(id, status) { return this.#write('PUT', `${BASE}/users/${enc(id)}/status`, { status }); }
  deleteUser(id) { return this.#write('DELETE', `${BASE}/users/${enc(id)}`); }

  // Exams ----------------------------------------------------------------
  /** @param {{status?: string, cursor?: string, limit?: number}} [query] status may be a comma list ("live,waiting") */
  exams(query = {}, options = {}) { return this.#read(`${BASE}/exams`, query, options); }
  /** @param {{page?: number, limit?: number, q?: string}} [query] participants page */
  exam(id, query = {}, options = {}) { return this.#read(`${BASE}/exams/${enc(id)}`, query, options); }
  /** Questions (with answers), datasets with samples, paper audit. */
  examPaper(id, options = {}) { return this.#read(`${BASE}/exams/${enc(id)}/paper`, {}, options); }
  /** Uploaded files and the questions that use them. */
  examMedia(id, options = {}) { return this.#read(`${BASE}/exams/${enc(id)}/media`, {}, options); }
  /** @param {{cursor?: string, limit?: number}} [query] jobs submitted for the room */
  examJobs(id, query = {}, options = {}) { return this.#read(`${BASE}/exams/${enc(id)}/jobs`, query, options); }
  endExam(id) { return this.#write('POST', `${BASE}/exams/${enc(id)}/end`); }
  deleteExam(id) { return this.#write('DELETE', `${BASE}/exams/${enc(id)}`); }

  // Meetings -------------------------------------------------------------
  /** @param {{status?: 'open'|'closed'|'', cursor?: string, limit?: number}} [query] */
  meetings(query = {}, options = {}) { return this.#read(`${BASE}/meetings`, query, options); }
  meeting(id, options = {}) { return this.#read(`${BASE}/meetings/${enc(id)}`, {}, options); }
  closeMeeting(id) { return this.#write('POST', `${BASE}/meetings/${enc(id)}/close`); }

  // Jobs and queue -------------------------------------------------------
  /** @param {{state?: string, cursor?: string, limit?: number}} [query] */
  jobs(query = {}, options = {}) { return this.#read(`${BASE}/jobs`, query, options); }
  /** @param {{window?: number}} [query] seconds, 60..604800 */
  jobStats(query = {}, options = {}) { return this.#read(`${BASE}/jobs/stats`, query, options); }
  job(id, options = {}) { return this.#read(`${BASE}/jobs/${enc(id)}`, {}, options); }
  retryJob(id) { return this.#write('POST', `${BASE}/jobs/${enc(id)}/retry`); }
  queueSettings(options = {}) { return this.#read(`${BASE}/queue/settings`, {}, options); }
  /** @param {object} changes e.g. {slots: 12}; null resets a setting to its default */
  updateQueueSettings(changes) { return this.#write('PATCH', `${BASE}/queue/settings`, changes); }
  /** Run waiting jobs now. @returns {Promise<{ran: number, queuedBefore: number, queuedAfter: number}>} */
  drainQueue() { return this.#write('POST', `${BASE}/queue/drain`); }

  // Platform -------------------------------------------------------------
  rateLimits(options = {}) { return this.#read(`${BASE}/rate-limits`, {}, options); }
  /**
   * @param {{enabled?: boolean, rules?: Object<string, {burst: number, every: number}|null>}} changes
   *        a null rule resets it to its default
   */
  updateRateLimits(changes) { return this.#write('PATCH', `${BASE}/rate-limits`, changes); }
  /** @param {{limit?: number, cursor?: string, subject?: string, path?: string, minStatus?: number}} [query] */
  requests(query = {}, options = {}) { return this.#read(`${BASE}/requests`, query, options); }
  /** Totals, latency, routes and a server timeline. @param {{window?: number}} [query] seconds */
  requestSummary(query = {}, options = {}) { return this.#read(`${BASE}/requests/summary`, query, options); }
  /** Failed requests by caller and by route. @param {{hours?: number}} [query] 1, 6, 24, 72 or 168 */
  requestFailures(query = {}, options = {}) { return this.#read(`${BASE}/requests/failures`, query, options); }
  services(options = {}) { return this.#read(`${BASE}/services`, {}, options); }
  /** @param {{limit?: number}} [query] */
  audit(query = {}, options = {}) { return this.#read(`${BASE}/audit`, query, options); }

  // Plumbing -------------------------------------------------------------
  async #read(path, query, { signal } = {}) {
    try {
      return await this.#http.get(path, { query, signal });
    } catch (error) {
      throw this.#observe(error);
    }
  }

  async #write(method, path, body) {
    const idempotencyKey = newIdempotencyKey(); // shared by the CSRF retry: the action happens once
    const send = () => this.#http.request(method, path, {
      body, idempotencyKey, headers: { [CSRF_HEADER]: this.#csrf },
    });
    try {
      return await send();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ADMIN_CSRF_FAILED') {
        try {
          await this.session();
          return await send();
        } catch (retryError) {
          throw this.#observe(retryError);
        }
      }
      throw this.#observe(error);
    }
  }

  #observe(error) {
    if (error instanceof ApiError && error.status === 401 && error.code !== 'ADMIN_INVALID_CREDENTIALS') {
      this.#csrf = '';
      this.#onUnauthorized(error);
    }
    return error;
  }
}

/** Where the console opens a stored file (the admin cookie is scoped to /api/v1/admin). */
export const mediaUrl = (id) => `${BASE}/media/${enc(id)}`;

/** Whether a session's role may change state. */
export const canOperate = (session) => OPERATOR_ROLES.has(session?.admin?.role);
