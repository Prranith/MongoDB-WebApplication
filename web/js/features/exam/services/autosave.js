/**
 * Debounced per-question autosave. Each question saves at most once in
 * flight; edits made while a save runs are saved right after it.
 */

/** @typedef {'pending'|'saving'|'saved'|'error'} SaveState */

export class AutosaveQueue {
  #save;
  #delay;
  #onState;
  #timers = new Map();
  #inFlight = new Map();
  #again = new Set();
  #disposed = false;

  /**
   * @param {{save: (questionId: string) => Promise<unknown>, delay?: number, onState?: (questionId: string, state: SaveState, error?: unknown) => void}} options
   */
  constructor({ save, delay = 1500, onState = () => {} }) {
    this.#save = save;
    this.#delay = delay;
    this.#onState = onState;
  }

  /** An answer changed: save it after a pause in typing. */
  schedule(questionId) {
    if (this.#disposed) return;
    clearTimeout(this.#timers.get(questionId));
    this.#onState(questionId, 'pending');
    this.#timers.set(questionId, setTimeout(() => this.flush(questionId), this.#delay));
  }

  /** Save one question now if it has a pending change. */
  async flush(questionId) {
    if (!this.#timers.has(questionId)) return this.#inFlight.get(questionId);
    clearTimeout(this.#timers.get(questionId));
    this.#timers.delete(questionId);
    if (this.#inFlight.has(questionId)) {
      this.#again.add(questionId);
      return this.#inFlight.get(questionId);
    }
    const run = this.#run(questionId);
    this.#inFlight.set(questionId, run);
    return run;
  }

  /** Drop a pending save (the answer was just submitted). */
  cancel(questionId) {
    clearTimeout(this.#timers.get(questionId));
    this.#timers.delete(questionId);
    this.#again.delete(questionId);
  }

  async #run(questionId) {
    this.#onState(questionId, 'saving');
    try {
      await this.#save(questionId);
      if (!this.#disposed) this.#onState(questionId, 'saved');
    } catch (error) {
      if (!this.#disposed) this.#onState(questionId, 'error', error);
    } finally {
      this.#inFlight.delete(questionId);
      if (this.#again.delete(questionId) && !this.#disposed) {
        this.#timers.set(questionId, 0);
        this.flush(questionId);
      }
    }
  }

  /** True while anything is waiting or saving. */
  get busy() {
    return this.#timers.size > 0 || this.#inFlight.size > 0;
  }

  /** Save everything pending now (before finishing or leaving). */
  async flushAll() {
    await Promise.all([...this.#timers.keys()].map((id) => this.flush(id)));
    await Promise.all([...this.#inFlight.values()]);
  }

  dispose() {
    this.#disposed = true;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}
