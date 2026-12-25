/**
 * A tiny promise-based key/value store over one IndexedDB object store.
 * Values may be anything structured-clonable (Blobs, FileSystemHandles).
 * Keys may be arrays ([accountId, path]).
 */
export class IdbStore {
  #dbName;
  #storeName;
  #factory;
  #db = null;

  /**
   * @param {string} dbName
   * @param {string} storeName
   * @param {IDBFactory|null} [factory]  injected in tests; defaults to the browser's indexedDB
   */
  constructor(dbName, storeName, factory = globalThis.indexedDB ?? null) {
    this.#dbName = dbName;
    this.#storeName = storeName;
    this.#factory = factory;
  }

  get available() { return Boolean(this.#factory); }

  get(key) { return this.#request('readonly', (store) => store.get(key)).then((value) => value ?? null); }
  put(key, value) { return this.#request('readwrite', (store) => store.put(value, key)).then(() => undefined); }
  delete(key) { return this.#request('readwrite', (store) => store.delete(key)).then(() => undefined); }

  /** Move a value to a new key (no-op when the old key is empty). */
  async move(from, to) {
    const value = await this.get(from);
    if (value === null) return;
    await this.put(to, value);
    await this.delete(from);
  }

  close() {
    this.#db?.close();
    this.#db = null;
  }

  async #open() {
    if (!this.#factory) throw new Error('This browser has no IndexedDB, so binary files cannot be stored.');
    if (this.#db) return this.#db;
    this.#db = await new Promise((resolve, reject) => {
      const request = this.#factory.open(this.#dbName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(this.#storeName)) request.result.createObjectStore(this.#storeName);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Could not open browser storage.'));
      request.onblocked = () => reject(new Error('Browser storage is blocked by another tab.'));
    });
    this.#db.onversionchange = () => this.close();
    return this.#db;
  }

  async #request(mode, run) {
    const db = await this.#open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.#storeName, mode);
      const request = run(tx.objectStore(this.#storeName));
      let result;
      request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? request.error);
      tx.onabort = () => reject(tx.error ?? new Error('Browser storage refused the change (full?).'));
    });
  }
}
