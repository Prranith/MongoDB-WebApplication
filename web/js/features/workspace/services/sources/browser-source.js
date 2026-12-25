/**
 * BrowserFileSource: the account's workspace kept in this browser. The tree
 * (text content included) is one localStorage entry, as before; binary files
 * are Blobs in IndexedDB keyed by [accountId, path].
 */
import { legacyStorage, LocalStore } from '../../../../core/storage.js';
import { FileTree } from '../../domain/file-tree.js';
import { IdbStore } from './idb-store.js';

/** @implements {import('./file-source.js').FileSource} */
export class BrowserFileSource {
  kind = 'browser';
  writable = true;
  sessionKey = 'session';
  label = 'Browser workspace';
  truncated = false;

  #accountId;
  #store;
  #blobs;
  #legacy;

  /**
   * @param {string} accountId
   * @param {{store?: {get: Function, set: Function}, blobs?: {get: Function, put: Function, delete: Function, move: Function},
   *          legacy?: (key: string) => any}} [deps]  injected in tests
   */
  constructor(accountId, { store, blobs, legacy = (key) => legacyStorage.json(key) } = {}) {
    this.#accountId = accountId || 'guest';
    this.#store = store ?? new LocalStore(`workspace:${this.#accountId}`);
    this.#blobs = blobs ?? new IdbStore('codeleaf-workspace-files', 'blobs');
    this.#legacy = legacy;
  }

  /** The tree, synchronously (the composition root needs it before the first render). */
  loadNow() {
    const saved = this.#store.get('files', null);
    if (Array.isArray(saved)) return new FileTree(saved);
    const tree = FileTree.fromLegacy(this.#legacy(`mongosandbox_files:${this.#accountId}`));
    this.save(tree);
    return tree;
  }

  async load() { return this.loadNow(); }

  /** @returns {boolean} false when the browser refused (quota) */
  save(tree) { return this.#store.set('files', tree.toJSON()); }

  async apply(change) {
    if (change.op === 'rename') {
      for (const { from, to, binary } of change.moved) {
        if (binary) await this.#blobs.move(this.#key(from), this.#key(to));
      }
    } else if (change.op === 'remove') {
      for (const path of change.removed) await this.#blobs.delete(this.#key(path));
    }
  }

  readBlob(path) { return this.#blobs.get(this.#key(path)); }
  writeBlob(path, blob) { return this.#blobs.put(this.#key(path), blob); }

  #key(path) { return [this.#accountId, path]; }
}

