/**
 * Recent runs (pure). Newest first, capped; favourites are never trimmed
 * away by the cap (the old app dropped them once 50 newer runs piled up).
 */

const MAX_SOURCE_CHARS = 20_000;

/**
 * @typedef {object} RunRecord
 * @property {string} id
 * @property {string} path        file that ran
 * @property {string} runner      runner id ("mongo", "sql", "code")
 * @property {string} label       short title ("Python", "MongoDB")
 * @property {string} source      what ran (trimmed to 20k characters)
 * @property {boolean} ok
 * @property {string} status      runner-specific status ("ok", "timeout", "QUERY_FAILED"...)
 * @property {number} durationMs
 * @property {number|null} count  documents/rows when meaningful
 * @property {string} at          ISO time
 * @property {boolean} favorite
 */

export class RunHistory {
  /** @type {RunRecord[]} */
  #entries;
  #max;
  #now;

  constructor(entries = [], { max = 50, now = () => new Date() } = {}) {
    this.#entries = Array.isArray(entries) ? entries.filter((e) => e && e.id && typeof e.source === 'string') : [];
    this.#max = max;
    this.#now = now;
  }

  /** @returns {RunRecord[]} newest first */
  list() { return [...this.#entries]; }
  toJSON() { return this.list(); }
  get(id) { return this.#entries.find((entry) => entry.id === id) ?? null; }

  /** Record a run and trim the oldest non-favourite runs beyond the cap. */
  add({ path, runner, label = '', source = '', ok, status = '', durationMs = 0, count = null }) {
    const at = this.#now();
    const entry = {
      id: `${at.getTime().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      path: String(path ?? ''),
      runner: String(runner ?? ''),
      label: String(label),
      source: String(source).slice(0, MAX_SOURCE_CHARS),
      ok: Boolean(ok),
      status: String(status),
      durationMs: Number(durationMs) || 0,
      count: Number.isFinite(count) ? count : null,
      at: at.toISOString(),
      favorite: false,
    };
    this.#entries.unshift(entry);
    this.#trim();
    return entry;
  }

  toggleFavorite(id) {
    const entry = this.get(id);
    if (entry) entry.favorite = !entry.favorite;
    return entry;
  }

  remove(id) {
    this.#entries = this.#entries.filter((entry) => entry.id !== id);
  }

  /** Clear everything, or keep favourites. */
  clear({ keepFavorites = false } = {}) {
    this.#entries = keepFavorites ? this.#entries.filter((entry) => entry.favorite) : [];
  }

  /** Follow a file rename so "open file" still works. */
  renamePath(from, to) {
    for (const entry of this.#entries) if (entry.path === from) entry.path = to;
  }

  #trim() {
    while (this.#entries.length > this.#max) {
      const index = this.#entries.findLastIndex((entry) => !entry.favorite);
      if (index < 0) break;
      this.#entries.splice(index, 1);
    }
  }
}
