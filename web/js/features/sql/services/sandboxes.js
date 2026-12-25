/**
 * Per-file SQL sandboxes. The server is stateless: each .sql file keeps the
 * `tables` snapshot its last query returned (in browser storage, per account)
 * and sends it with the next query. Files that never changed data keep none
 * and run against the practice tables.
 */
import { EventBus } from '../../../core/events.js';

const PREFIX = 'tables:';

export class SqlSandboxes {
  #workbench = null;
  #memory = new Map();   // fallback when browser storage is full
  #events = new EventBus();
  #warned = false;

  /** Follow renames/deletes and account switches. */
  attach(workbench) {
    this.#workbench = workbench;
    workbench.on('file:renamed', ({ from, to }) => this.#move(from, to));
    workbench.on('file:deleted', ({ path }) => this.reset(path, { silent: true }));
    workbench.on('account', () => { this.#memory.clear(); this.#emit(null); });
  }

  /** Be told when a file's snapshot changes: handler({path}). */
  onChange(handler) {
    return this.#events.on('change', handler);
  }

  /** The file's snapshot, or null when it uses the practice tables. */
  get(path) {
    if (this.#memory.has(path)) return this.#memory.get(path);
    return this.#store()?.get(PREFIX + path, null) ?? null;
  }

  has(path) { return this.get(path) !== null; }

  /**
   * Keep a snapshot. Returns false when it could only be kept for this session.
   * @returns {boolean}
   */
  set(path, tables) {
    const saved = Boolean(this.#store()?.set(PREFIX + path, tables));
    if (saved) this.#memory.delete(path);
    else {
      this.#memory.set(path, tables);
      this.#store()?.remove(PREFIX + path);
    }
    this.#emit(path);
    if (!saved && !this.#warned) {
      this.#warned = true;
      return false;
    }
    return true;
  }

  /** Forget a file's changes (back to the practice tables). */
  reset(path, { silent = false } = {}) {
    this.#memory.delete(path);
    this.#store()?.remove(PREFIX + path);
    if (!silent) this.#emit(path);
  }

  #move(from, to) {
    const tables = this.get(from);
    if (tables === null) return;
    this.reset(from, { silent: true });
    this.set(to, tables);
  }

  #store() {
    return this.#workbench?.storage('sql') ?? null;
  }

  #emit(path) {
    this.#events.emit('change', { path });
  }
}
