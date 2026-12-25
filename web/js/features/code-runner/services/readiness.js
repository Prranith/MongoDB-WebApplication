/**
 * Which runtimes the server has warm, from GET /executions/languages.
 * Cached; refreshed in the background when stale or after a run.
 */

const STALE_MS = 60_000;

export class Readiness {
  #api;
  #items = new Map();
  #fetchedAt = 0;
  #pending = null;

  /** @param {{api: import('../../../api/executions.js').ExecutionsApi}} deps */
  constructor({ api }) {
    this.#api = api;
  }

  /** Refresh unless a request is in flight. Never rejects. */
  refresh() {
    if (!this.#pending) {
      this.#pending = this.#api.languages()
        .then((body) => {
          this.#items = new Map((body?.items ?? []).map((item) => [item.id, item]));
          this.#fetchedAt = Date.now();
        })
        .catch(() => {})
        .finally(() => { this.#pending = null; });
    }
    return this.#pending;
  }

  /**
   * Known state of a language right now (refreshing in the background when stale).
   * @returns {'ready'|'warming'|'offline'|'unknown'}
   */
  state(language) {
    if (Date.now() - this.#fetchedAt > STALE_MS) this.refresh();
    if (!this.#fetchedAt) return 'unknown';
    const item = this.#items.get(language);
    if (!item) return 'offline';
    return item.ready ? 'ready' : 'warming';
  }
}
