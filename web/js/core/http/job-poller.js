/**
 * Follows a queued job (202 {"job": {...}}) via GET /api/v1/jobs/{id} until it
 * finishes, reporting queue position as progress events.
 *
 * Pattern: Polling loop with an injected Strategy (describeJob) for the
 * progress text, and injected sleep/clock so tests run without waiting.
 * Network blips and 503s are tolerated, but only up to a cap of consecutive
 * failures, so a lost server cannot leave a spinner running forever.
 */
import { ApiError, networkError } from './api-error.js';
import { parseBody, sleep as defaultSleep } from './support.js';

export const DEFAULT_POLL_DELAYS = Object.freeze([700, 1000, 1500, 2200, 3200, 4500, 6000, 8000]);

/** The progress event shown while a job waits or runs. */
export function defaultDescribeJob(job) {
  const running = job.state === 'running';
  return {
    type: 'progress',
    stage: 'queued',
    percent: running ? 50 : 8,
    label: running ? 'Running on the server'
      : job.position > 0 ? `Queued: ${job.position} ahead of yours` : 'Queued: yours is next',
  };
}

export class JobPoller {
  #fetch;
  #delays;
  #describe;
  #sleep;
  #now;
  #maxTransientFailures;
  #maxWaitMs;

  constructor({
    fetchImpl, delays = DEFAULT_POLL_DELAYS, describeJob = defaultDescribeJob, sleep = defaultSleep,
    now = () => Date.now(), maxTransientFailures = 15, maxWaitMs = Infinity,
  } = {}) {
    this.#fetch = fetchImpl;
    this.#delays = delays;
    this.#describe = describeJob;
    this.#sleep = sleep;
    this.#now = now;
    this.#maxTransientFailures = maxTransientFailures;
    this.#maxWaitMs = maxWaitMs;
  }

  /**
   * @param {{id: string, state?: string, position?: number}} job
   * @param {{signal?: AbortSignal, onProgress?: (event: object) => void}} [options]
   * @returns {Promise<{status: number, body: *, headers: Headers}>} the first answer that is not "still queued"
   */
  async poll(job, { signal, onProgress } = {}) {
    const deadline = this.#now() + this.#maxWaitMs;
    let current = job;
    let failures = 0;
    for (let attempt = 0; ; attempt += 1) {
      onProgress?.(this.#describe(current));
      await this.#sleep(this.#delays[Math.min(attempt, this.#delays.length - 1)], signal);
      if (this.#now() > deadline) {
        throw new ApiError({ status: 0, code: 'JOB_TIMEOUT', message: 'The server is taking too long to finish. Try again later.' });
      }
      const response = await this.#fetchJob(current.id, signal);
      if (!response || response.status === 503) {
        failures += 1;
        if (failures > this.#maxTransientFailures) {
          throw networkError('Lost contact with the server while waiting for the result. Check your connection.');
        }
        continue;
      }
      failures = 0;
      const body = await parseBody(response);
      if (response.status === 202 && body?.job) {
        current = body.job;
        continue;
      }
      return { status: response.status, body, headers: response.headers };
    }
  }

  /** The job's response, or null after a network error (aborts propagate). */
  async #fetchJob(id, signal) {
    try {
      return await this.#fetch(`/api/v1/jobs/${encodeURIComponent(id)}`,
        { headers: { Accept: 'application/json' }, signal, credentials: 'same-origin' });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return null;
    }
  }
}
