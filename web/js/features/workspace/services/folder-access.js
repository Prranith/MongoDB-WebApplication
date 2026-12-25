/**
 * Access to local folders: the File System Access directory picker, the
 * remembered handle per account (IndexedDB; browsers never reveal the
 * absolute path), permission checks, and the <input webkitdirectory>
 * fallback for browsers without the API.
 */
import { IdbStore } from './sources/idb-store.js';
import { snapshotFromFileList } from './sources/snapshot-source.js';

const READ_WRITE = Object.freeze({ mode: 'readwrite' });
/** Where the old app kept its single folder handle (adopted once, then removed). */
const LEGACY = { db: 'codexa-workspace', store: 'handles', key: 'primary' };

export class FolderAccess {
  #win;
  #handles;
  #legacy;

  /**
   * @param {{win?: object, handles?: IdbStore, legacy?: IdbStore|null}} [deps]  injected in tests
   */
  constructor({ win = globalThis, handles, legacy } = {}) {
    this.#win = win;
    this.#handles = handles ?? new IdbStore('codeleaf-workspace-folders', 'handles', win.indexedDB ?? null);
    this.#legacy = legacy === undefined ? null : legacy;
  }

  /** True when folders can be opened read-write (Chrome, Edge over HTTPS or localhost). */
  get supported() { return typeof this.#win.showDirectoryPicker === 'function' && this.#handles.available; }

  /** Let the user choose a folder and grant read-write access. Rejects with AbortError when cancelled. */
  async pick() {
    const handle = await this.#win.showDirectoryPicker({ id: 'codeleaf-workspace', mode: 'readwrite' });
    if (!await this.ensurePermission(handle)) {
      throw Object.assign(new Error('Write access to the folder was not granted.'), { name: 'NotAllowedError' });
    }
    return handle;
  }

  /** "granted", "prompt" or "denied" for read-write access. */
  async permission(handle) {
    if (typeof handle?.queryPermission !== 'function') return 'granted';
    try {
      return await handle.queryPermission(READ_WRITE);
    } catch {
      return 'denied';
    }
  }

  /**
   * True when read-write access is granted, asking for it when `request` is set.
   * Asking needs a user gesture (a click), so reconnecting is a button.
   */
  async ensurePermission(handle, { request = true } = {}) {
    if (await this.permission(handle) === 'granted') return true;
    if (!request || typeof handle?.requestPermission !== 'function') return false;
    return (await handle.requestPermission(READ_WRITE)) === 'granted';
  }

  remember(accountId, handle) { return this.#handles.put(accountId, handle); }
  forget(accountId) { return this.#handles.delete(accountId); }

  /** The folder last opened by this account (or the old app's folder, once), or null. */
  async stored(accountId) {
    if (!this.#handles.available) return null;
    const handle = await this.#handles.get(accountId).catch(() => null);
    if (handle) return handle;
    const legacy = await this.#legacyStore();
    const old = legacy ? await legacy.get(LEGACY.key).catch(() => null) : null;
    if (!old) return null;
    await this.remember(accountId, old).catch(() => {});
    await legacy.delete(LEGACY.key).catch(() => {});
    return old;
  }

  /**
   * Fallback picker: a read-only folder snapshot through <input webkitdirectory>.
   * @returns {Promise<{name: string, files: Array<{path: string, file: File}>}|null>} null when cancelled
   */
  pickSnapshot() {
    const doc = this.#win.document;
    return new Promise((resolve) => {
      const input = doc.createElement('input');
      input.type = 'file';
      input.webkitdirectory = true;
      input.multiple = true;
      input.addEventListener('change', () => resolve(input.files?.length ? snapshotFromFileList(input.files) : null), { once: true });
      input.addEventListener('cancel', () => resolve(null), { once: true });
      input.click();
    });
  }

  /** The old database, only when it exists (opening would otherwise create it). */
  async #legacyStore() {
    if (this.#legacy) return this.#legacy;
    const factory = this.#win.indexedDB;
    if (typeof factory?.databases !== 'function') return null;
    try {
      const names = (await factory.databases()).map((db) => db.name);
      if (!names.includes(LEGACY.db)) return null;
    } catch {
      return null;
    }
    this.#legacy = new IdbStore(LEGACY.db, LEGACY.store, factory);
    return this.#legacy;
  }
}
