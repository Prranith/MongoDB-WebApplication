/**
 * Backs the "workspace.session" extension point (WorkspaceSession in
 * core/context.js): the active file as a snapshot, plus change notifications.
 *
 * The page plugs in a live source while it is mounted; otherwise the hub
 * falls back to the last persisted active file so a consumer (the meeting
 * dock) still has something to show.
 */

/** @typedef {import('../../../core/context.js').WorkspaceSnapshot} WorkspaceSnapshot */

export class SessionHub {
  #live = null;
  #fallback = () => null;
  #listeners = new Set();

  /** The read-only object provided as "workspace.session". */
  get api() {
    return Object.freeze({
      snapshot: () => this.snapshot(),
      subscribe: (listener) => this.subscribe(listener),
    });
  }

  /** @returns {WorkspaceSnapshot|null} */
  snapshot() {
    try {
      return (this.#live ?? this.#fallback)() ?? null;
    } catch (error) {
      console.error('[workspace.session] snapshot failed', error);
      return null;
    }
  }

  subscribe(listener) {
    if (typeof listener !== 'function') throw new Error('subscribe(listener) needs a function');
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Use a live snapshot source (the mounted editor); pass null to detach. */
  setLive(source) {
    this.#live = typeof source === 'function' ? source : null;
    this.notify();
  }

  /** Source used while no editor is mounted. */
  setFallback(source) {
    this.#fallback = typeof source === 'function' ? source : () => null;
    if (!this.#live) this.notify();
  }

  notify() {
    const snapshot = this.snapshot();
    for (const listener of [...this.#listeners]) {
      try { listener(snapshot); } catch (error) { console.error('[workspace.session] listener failed', error); }
    }
  }
}
