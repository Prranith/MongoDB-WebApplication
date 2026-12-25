/**
 * A polling loop: runs `task` now and then again after `delay()` ms, never
 * overlapping, backing off after errors, polling at once when the tab becomes
 * visible again and pausing while it is hidden (unless `whileHidden`).
 */

const MAX_BACKOFF_MS = 60_000;

export class Poller {
  #task;
  #delay;
  #whileHidden;
  #onError;
  #timer = null;
  #running = false;
  #stopped = true;
  #failures = 0;
  #controller = null;
  #onVisibility = () => {
    if (!document.hidden && !this.#stopped) this.#schedule(0);
  };

  /**
   * @param {(signal: AbortSignal) => Promise<unknown>} task
   * @param {{delay: () => number, whileHidden?: boolean, onError?: (error: unknown) => void}} options
   */
  constructor(task, { delay, whileHidden = false, onError = () => {} }) {
    this.#task = task;
    this.#delay = delay;
    this.#whileHidden = whileHidden;
    this.#onError = onError;
  }

  start() {
    if (!this.#stopped) return;
    this.#stopped = false;
    document.addEventListener('visibilitychange', this.#onVisibility);
    this.#schedule(0);
  }

  stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#controller?.abort();
    document.removeEventListener('visibilitychange', this.#onVisibility);
  }

  /** Poll as soon as possible (e.g. after an action changed the state). */
  poke() {
    if (!this.#stopped && !this.#running) this.#schedule(0);
  }

  #schedule(ms) {
    clearTimeout(this.#timer);
    if (!this.#stopped) this.#timer = setTimeout(() => this.#tick(), ms);
  }

  async #tick() {
    if (this.#stopped || this.#running) return;
    if (!this.#whileHidden && document.hidden) return;
    this.#running = true;
    this.#controller = new AbortController();
    try {
      await this.#task(this.#controller.signal);
      this.#failures = 0;
    } catch (error) {
      if (error?.name !== 'AbortError') {
        this.#failures += 1;
        this.#onError(error);
      }
    } finally {
      this.#running = false;
    }
    const base = this.#delay();
    this.#schedule(this.#failures ? Math.min(base * 2 ** this.#failures, MAX_BACKOFF_MS) : base);
  }
}

/**
 * @param {(signal: AbortSignal) => Promise<unknown>} task
 * @param {{delay: () => number, whileHidden?: boolean, onError?: (error: unknown) => void}} options
 * @returns {{start: () => void, stop: () => void, poke: () => void}}
 */
export function createPoller(task, options) {
  return new Poller(task, options);
}
