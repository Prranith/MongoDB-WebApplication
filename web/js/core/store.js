/**
 * A tiny observable state container.
 *
 * Each feature owns its own store (no global mutable object shared by every
 * file, as the old `S` was). Views subscribe to the keys they render.
 */
export class Store {
  #state;
  #listeners = new Set();

  constructor(initial = {}) {
    this.#state = { ...initial };
  }

  get state() {
    return this.#state;
  }

  get(key) {
    return this.#state[key];
  }

  /** Shallow-merge a patch (object or updater function) and notify. */
  set(patch) {
    const next = typeof patch === 'function' ? patch(this.#state) : patch;
    const changed = Object.keys(next).filter((key) => !Object.is(this.#state[key], next[key]));
    if (changed.length === 0) return;
    this.#state = { ...this.#state, ...next };
    for (const listener of [...this.#listeners]) listener(this.#state, changed);
  }

  /** Listen to every change; returns an unsubscribe function. */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Listen to changes of selected keys only. */
  watch(keys, listener) {
    const wanted = new Set(Array.isArray(keys) ? keys : [keys]);
    return this.subscribe((state, changed) => {
      if (changed.some((key) => wanted.has(key))) listener(state);
    });
  }
}
