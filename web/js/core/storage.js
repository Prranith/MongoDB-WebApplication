/**
 * The only module that touches Web Storage.
 *
 *   LocalStore     namespaced ("codeleaf:<ns>:<key>"), JSON-safe; scope "local"
 *                  (localStorage, the default) or "session" (sessionStorage, per tab)
 *   legacyStorage  read-only access to the old app's un-namespaced keys, for
 *                  one-time migrations
 *
 * Nothing here throws: private mode, a full quota or a missing storage (tests)
 * read as "nothing stored" and failed writes return false.
 */

/** @typedef {'local'|'session'} StorageScope */

/** @param {StorageScope} scope @returns {Storage|null} */
function backend(scope) {
  try {
    const storage = scope === 'session' ? globalThis.sessionStorage : globalThis.localStorage;
    return storage ?? null;
  } catch {
    return null; // access itself can throw (blocked cookies)
  }
}

export class LocalStore {
  #prefix;
  #scope;

  /**
   * @param {string} namespace
   * @param {{scope?: StorageScope}} [options]
   */
  constructor(namespace, { scope = 'local' } = {}) {
    this.#prefix = `codeleaf:${namespace}:`;
    this.#scope = scope === 'session' ? 'session' : 'local';
  }

  get(key, fallback = null) {
    try {
      const value = backend(this.#scope)?.getItem(this.#prefix + key) ?? null;
      return value === null ? fallback : JSON.parse(value);
    } catch {
      return fallback;
    }
  }

  set(key, value) {
    try {
      const storage = backend(this.#scope);
      if (!storage) return false;
      storage.setItem(this.#prefix + key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  remove(key) {
    try { backend(this.#scope)?.removeItem(this.#prefix + key); } catch { /* ignore */ }
  }
}

/** The old app's keys in localStorage (no "codeleaf:" namespace). Read-only. */
export const legacyStorage = Object.freeze({
  /** Raw text of `key`, or null. */
  text(key) {
    try {
      return backend('local')?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },

  /** Parsed JSON of `key`, or null when missing or not JSON. */
  json(key) {
    const value = legacyStorage.text(key);
    if (value === null) return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  },

  /** Every key that starts with `prefix`. */
  keys(prefix = '') {
    try {
      const storage = backend('local');
      if (!storage) return [];
      const keys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key !== null && key.startsWith(prefix)) keys.push(key);
      }
      return keys;
    } catch {
      return [];
    }
  },
});
