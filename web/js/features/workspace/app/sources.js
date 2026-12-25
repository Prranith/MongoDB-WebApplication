/**
 * SourceManager: chooses the workspace's FileSource. Every account starts on
 * its browser workspace; a local folder it opened before is reopened at
 * start-up when the browser still grants access, or offered as "Reconnect"
 * (permission can only be asked for on a click).
 */
import { LocalFolderSource } from '../services/sources/local-folder-source.js';
import { SnapshotSource } from '../services/sources/snapshot-source.js';

export class SourceManager {
  #controller;
  #access;
  #makeLocal;
  #makeSnapshot;
  #account = 'guest';
  #browser = null;
  #pendingHandle = null;
  #generation = 0;

  /**
   * @param {object} deps
   * @param {import('./controller.js').WorkspaceController} deps.controller
   * @param {import('../services/folder-access.js').FolderAccess} deps.access
   * @param {(handle: object) => object} [deps.makeLocal]                 injected in tests
   * @param {(name: string, files: object[]) => object} [deps.makeSnapshot]
   */
  constructor({ controller, access, makeLocal = (handle) => new LocalFolderSource(handle),
    makeSnapshot = (name, files) => new SnapshotSource(name, files) }) {
    this.#controller = controller;
    this.#access = access;
    this.#makeLocal = makeLocal;
    this.#makeSnapshot = makeSnapshot;
  }

  /** True when folders open read-write; otherwise "Open Folder" makes a read-only snapshot. */
  get canWriteFolders() { return this.#access.supported; }

  /**
   * The controller was just loaded with `browser` for `accountId`: reopen the
   * account's remembered folder if access is still granted.
   */
  async start(accountId, browser) {
    const generation = ++this.#generation;
    this.#account = accountId;
    this.#browser = browser;
    this.#pendingHandle = null;
    this.#controller.setReconnect(null);
    const handle = await this.#access.stored(accountId).catch(() => null);
    if (!handle || generation !== this.#generation) return;
    if (await this.#access.permission(handle) === 'granted') {
      await this.#useLocal(handle, generation).catch((error) => console.warn('[workspace] could not reopen the folder', error));
    } else {
      this.#pendingHandle = handle;
      this.#controller.setReconnect({ name: handle.name });
    }
  }

  /**
   * Let the user pick a folder (a click). Read-write where supported, else a read-only snapshot.
   * @returns {Promise<boolean>} false when cancelled
   */
  async openFolder() {
    if (this.#access.supported) {
      let handle;
      try {
        handle = await this.#access.pick();
      } catch (error) {
        if (error?.name === 'AbortError') return false;
        throw error;
      }
      await this.#access.remember(this.#account, handle).catch(() => {});
      await this.#useLocal(handle, ++this.#generation);
      return true;
    }
    const picked = await this.#access.pickSnapshot();
    if (!picked?.files.length) return false;
    const source = this.#makeSnapshot(picked.name, picked.files);
    const tree = await source.load();
    this.#generation += 1;
    this.#controller.useSource(source, tree);
    return true;
  }

  /** Ask again for access to the remembered folder (must run in a click handler). */
  async reconnect() {
    const handle = this.#pendingHandle;
    if (!handle) return false;
    if (!await this.#access.ensurePermission(handle, { request: true })) return false;
    await this.#useLocal(handle, ++this.#generation);
    return true;
  }

  /** Stop offering to reconnect the remembered folder. */
  async forgetFolder() {
    this.#pendingHandle = null;
    this.#controller.setReconnect(null);
    await this.#access.forget(this.#account).catch(() => {});
  }

  /** Back to the browser workspace; the folder is no longer reopened at start-up. */
  async closeFolder() {
    if (this.#controller.source?.kind === 'local') await this.#access.forget(this.#account).catch(() => {});
    this.#generation += 1;
    this.#controller.useSource(this.#browser, await this.#browser.load());
  }

  /** Read the current source again (files changed on disk). */
  async reload() {
    const source = this.#controller.source;
    if (!source) return;
    const generation = ++this.#generation;
    const tree = await source.load();
    if (generation === this.#generation) this.#controller.useSource(source, tree);
  }

  /**
   * Copy a read-only snapshot into the browser workspace (under a folder of its name) and switch to it.
   * @returns {Promise<number>} number of files copied
   */
  async copySnapshotToBrowser() {
    const snapshot = this.#controller.source;
    if (snapshot?.kind !== 'snapshot') return 0;
    const files = [];
    for (const { path, file } of snapshot.entries()) {
      const entry = this.#controller.tree.get(path);
      files.push(entry?.binary ? { path, blob: file } : { path, content: entry?.content ?? await file.text() });
    }
    await this.closeFolder();
    const folder = this.#controller.tree.uniqueName('', snapshot.label);
    const created = await this.#controller.importFiles(files, folder);
    return created.length;
  }

  async #useLocal(handle, generation) {
    const source = this.#makeLocal(handle);
    const tree = await source.load();
    if (generation !== this.#generation) return;
    this.#pendingHandle = null;
    this.#controller.setReconnect(null);
    this.#controller.useSource(source, tree);
  }
}
