/**
 * When the HTTP client may safely try a request again.
 *
 * Pattern: Strategy (inject a different policy, e.g. zero delays in tests).
 *  - A network failure is retried only for GETs and writes that carry an
 *    Idempotency-Key (the server then performs the action once).
 *  - 409 IDEMPOTENCY_IN_PROGRESS means the first attempt is still running:
 *    wait and ask again with the same key.
 * Delays grow linearly: networkDelayMs * (attempt + 1), inProgressDelayMs * (attempt + 1).
 */
export class RetryPolicy {
  #networkRetries;
  #networkDelayMs;
  #inProgressRetries;
  #inProgressDelayMs;

  constructor({ networkRetries = 2, networkDelayMs = 600, inProgressRetries = 5, inProgressDelayMs = 800 } = {}) {
    this.#networkRetries = networkRetries;
    this.#networkDelayMs = networkDelayMs;
    this.#inProgressRetries = inProgressRetries;
    this.#inProgressDelayMs = inProgressDelayMs;
  }

  /** @param {{method: string, headers: Headers}} init */
  canRetryNetwork(init) {
    return init.method === 'GET' || init.headers.has('Idempotency-Key');
  }

  /** Delay before retrying after a network failure on `attempt`, or null when exhausted. */
  networkDelay(attempt) {
    return attempt < this.#networkRetries ? this.#networkDelayMs * (attempt + 1) : null;
  }

  /** Delay before asking again after IDEMPOTENCY_IN_PROGRESS on `attempt`, or null when exhausted. */
  inProgressDelay(attempt) {
    return attempt < this.#inProgressRetries ? this.#inProgressDelayMs * (attempt + 1) : null;
  }
}
