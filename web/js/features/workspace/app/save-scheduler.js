/**
 * SaveScheduler: when edits reach the FileSource. It collects edited paths,
 * saves them after a short pause (or at once on flush), knows which files are
 * still unsaved ("dirty") and reports refused writes. No DOM, no UI store:
 * the owner mirrors `dirty` into its own state.
 *
 * `markDirty` and finished saves report a changed dirty list through
 * `onDirty`. `attach`, `rename` and `forget` are part of a larger change the
 * owner publishes in one go, so they stay silent; read `dirty` afterwards.
 */

export const SAVE_DELAY_MS = 400;

const defaultTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };

export class SaveScheduler {
  #source = null;
  #tree = null;
  /** Edited and not yet handed to the source. */
  #pending = new Set();
  /** Edited and not yet confirmed saved, in the order they were first edited. */
  #dirty = [];
  #inflight = Promise.resolve();
  #timer = null;
  #warned = false;
  #delay;
  #timers;
  #onDirty;
  #onFailure;

  /**
   * @param {object} [options]
   * @param {(dirty: string[]) => void} [options.onDirty]
   * @param {(detail: {source: string, error?: unknown}) => void} [options.onFailure]  a refused save
   *   (once until a save succeeds again) or a refused change handed to `track`
   * @param {number} [options.delayMs]
   * @param {{set: Function, clear: Function}} [options.timers]
   */
  constructor({ onDirty = () => {}, onFailure = () => {}, delayMs = SAVE_DELAY_MS, timers = defaultTimers } = {}) {
    this.#onDirty = onDirty;
    this.#onFailure = onFailure;
    this.#delay = delayMs;
    this.#timers = timers;
  }

  /** @returns {string[]} */
  get dirty() { return this.#dirty; }

  /** Save into another source/tree; earlier unsaved paths are dropped (the owner flushed first). */
  attach(source, tree) {
    this.#cancel();
    this.#source = source;
    this.#tree = tree;
    this.#pending.clear();
    this.#dirty = [];
  }

  /** `path` changed: save it after a pause. */
  markDirty(path) {
    this.#pending.add(path);
    if (!this.#dirty.includes(path)) {
      this.#dirty = [...this.#dirty, path];
      this.#onDirty(this.#dirty);
    }
    this.#cancel();
    this.#timer = this.#timers.set(() => this.flush(), this.#delay);
  }

  /** @param {Map<string, string>} moves  old path → new path */
  rename(moves) {
    this.#pending = new Set([...this.#pending].map((path) => moves.get(path) ?? path));
    this.#dirty = this.#dirty.map((path) => moves.get(path) ?? path);
  }

  /** @param {Iterable<string>} paths  deleted */
  forget(paths) {
    const gone = new Set(paths);
    gone.forEach((path) => this.#pending.delete(path));
    this.#dirty = this.#dirty.filter((path) => !gone.has(path));
  }

  /**
   * Save now. Returns false if the source refused synchronously; asynchronous
   * failures are reported through `onFailure`.
   */
  flush() {
    this.#cancel();
    if (!this.#source) return true;
    const paths = [...this.#pending];
    this.#pending.clear();
    let result;
    try {
      result = this.#source.save(this.#tree, paths);
    } catch (error) {
      result = Promise.reject(error);
    }
    if (typeof result?.then === 'function') {
      this.#inflight = result.then((ok) => this.#settled(paths, ok !== false), (error) => this.#settled(paths, false, error));
      return true;
    }
    this.#settled(paths, result !== false);
    return result !== false;
  }

  /** Save now and wait for the source (disk writes); true when nothing is left unsaved. */
  async saveNow() {
    const ok = this.flush();
    await this.#inflight;
    return ok && this.#pending.size === 0;
  }

  /** Report a failed asynchronous source operation; resolves to whether it succeeded. */
  track(promise) {
    return Promise.resolve(promise).then(() => true, (error) => {
      console.error('[workspace] the file source refused a change', error);
      this.#onFailure({ source: this.#kind(), error });
      return false;
    });
  }

  #settled(paths, ok, error) {
    if (ok) {
      const still = this.#dirty.filter((path) => this.#pending.has(path));
      if (still.length !== this.#dirty.length) {
        this.#dirty = still;
        this.#onDirty(still);
      }
      this.#warned = false;
      return;
    }
    paths.forEach((path) => { if (this.#tree.isFile(path)) this.#pending.add(path); });
    if (!this.#warned) {
      this.#warned = true;
      this.#onFailure({ source: this.#kind(), error });
    }
  }

  #kind() { return this.#source?.kind ?? 'browser'; }

  #cancel() {
    this.#timers.clear(this.#timer);
    this.#timer = null;
  }
}
