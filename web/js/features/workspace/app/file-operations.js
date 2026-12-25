/**
 * FileOperations: file use cases over the active FileSource (create, rename,
 * delete, import, edit, read bytes, expand/collapse). It changes the
 * in-memory FileTree first, so views stay synchronous, then hands the change
 * to the source through the SaveScheduler, and tells tabs, the session, run
 * history and contributions (`events`) what moved. Part of the
 * WorkspaceController facade; no DOM.
 */
import { mimeFor } from '../domain/file-kinds.js';
import { TreeError } from '../domain/file-tree.js';
import { starterContent } from '../domain/languages.js';
import { basename, dirname, joinPath, normalizePath } from '../domain/paths.js';
import { isPreviewPath } from '../domain/tabs.js';

export class FileOperations {
  #ui;
  #events;
  #state;
  #saves;
  #tabs;
  #session;
  #runs;

  /**
   * @param {object} deps
   * @param {import('../../../core/store.js').Store} deps.ui
   * @param {import('../../../core/events.js').EventBus} deps.events
   * @param {import('./workspace-state.js').WorkspaceState} deps.state
   * @param {import('./save-scheduler.js').SaveScheduler} deps.saves
   * @param {import('./document-tabs.js').DocumentTabs} deps.tabs
   * @param {import('./session-state.js').SessionState} deps.session
   * @param {import('./run-history-service.js').RunHistoryService} deps.runs
   */
  constructor({ ui, events, state, saves, tabs, session, runs }) {
    this.#ui = ui;
    this.#events = events;
    this.#state = state;
    this.#saves = saves;
    this.#tabs = tabs;
    this.#session = session;
    this.#runs = runs;
  }

  get #tree() { return this.#state.tree; }
  get #source() { return this.#state.source; }

  /** Create a file (starter content by extension unless given) and open it. */
  createFile(path, content) {
    this.#state.requireWritable();
    const target = normalizePath(path);
    const text = content ?? starterContent(target);
    this.#tree.createFile(target, text);
    this.#treeChanged({ op: 'create', path: target, type: 'file', content: text });
    this.#tabs.open(target);
    return target;
  }

  createFolder(path) {
    this.#state.requireWritable();
    const target = normalizePath(path);
    this.#tree.createFolder(target);
    this.#treeChanged({ op: 'create', path: target, type: 'folder' });
    return target;
  }

  /** Create a file with a free name next to `parent` (used by contributions). */
  createUniqueFile(name, content, parent = '') {
    return this.createFile(joinPath(parent, this.#tree.uniqueName(parent, name)), content);
  }

  rename(path, newName) {
    this.#state.requireWritable();
    const type = this.#tree.get(path)?.type ?? 'file';
    const result = this.#tree.rename(path, newName);
    if (!result.moved.length) return result;
    const map = new Map(result.moved.map(({ from, to }) => [from, to]));
    const active = this.#ui.get('active');
    this.#session.rename(map);
    this.#saves.rename(map);
    this.#ui.set({ ...this.#tabs.renamed(map), dirty: this.#saves.dirty });
    this.#treeChanged({ op: 'rename', from: result.from, to: result.to, type,
      moved: result.moved.map((move) => ({ ...move, binary: this.#tree.isBinary(move.to) })) });
    this.#runs.rename(result.moved);
    this.#session.save();
    for (const { from, to } of result.moved) this.#events.emit('file:renamed', { from, to });
    if (map.has(active)) this.#events.emit('active:changed', { path: map.get(active) });
    return result;
  }

  remove(path) {
    this.#state.requireWritable();
    const entry = this.#tree.get(path);
    const removed = this.#tree.remove(path);
    if (!removed.length) return removed;
    this.#tabs.closeRemoved(removed);
    this.#session.forget(removed);
    this.#saves.forget(removed);
    this.#ui.set({ dirty: this.#saves.dirty });
    this.#treeChanged({ op: 'remove', path: entry.path, type: entry.type, removed });
    this.#session.save();
    for (const p of removed) this.#events.emit('file:deleted', { path: p });
    return removed;
  }

  toggleFolder(path) { this.#tree.toggle(path); this.#treeChanged(); }
  collapseAll() { this.#tree.collapseAll(); this.#treeChanged(); }

  /**
   * New text for a file (editor typing, notebook, assistant). Saved after a short pause.
   * @param {string} source  who changed it ("editor", "view", "api"), so the editor can resync
   */
  updateContent(path, content, source = 'editor') {
    if (isPreviewPath(path) || !this.#tree.isFile(path) || this.#tree.isBinary(path) || !this.#state.writable()) return false;
    if (!this.#tree.write(path, content)) return false;
    this.#saves.markDirty(path);
    this.#events.emit('file:changed', { path, content: String(content), source });
    return true;
  }

  /** Bytes of a file (binary from the source, text as a Blob); null when missing. */
  async readBlob(path) {
    const entry = this.#tree.get(path);
    if (!entry || entry.type !== 'file') return null;
    if (!entry.binary) return new Blob([entry.content], { type: 'text/plain;charset=utf-8' });
    const blob = await this.#source.readBlob(entry.path);
    return blob && !blob.type ? new Blob([blob], { type: mimeFor(entry.path) }) : blob;
  }

  /**
   * Import files into `parent`; existing names get a "-2" suffix.
   * @param {Array<{path: string, content?: string, blob?: Blob}>} files  a `blob` is stored as a binary file
   * @returns {Promise<string[]>} created paths, once the source has stored them
   */
  async importFiles(files, parent = '') {
    this.#state.requireWritable();
    const created = [];
    const writes = [];
    for (const file of files) {
      const finalPath = this.#freePath(joinPath(parent, file.path));
      try {
        const write = this.#importOne(finalPath, file);
        if (write) writes.push(write);
        created.push(finalPath);
      } catch (error) {
        if (!(error instanceof TreeError)) throw error;
      }
    }
    if (created.length) this.#treeChanged();
    await this.#saves.track(Promise.all(writes));
    return created;
  }

  /** `target`, or the same name with a "-2" suffix when it is taken. */
  #freePath(target) {
    const folder = dirname(target);
    return joinPath(folder, this.#tree.uniqueName(folder, basename(target)));
  }

  /** Put one imported file into the tree; returns the source write to wait for, if any. */
  #importOne(path, { content, blob }) {
    if (blob) {
      this.#tree.createFile(path, '', { binary: true, size: blob.size });
      return this.#source.writeBlob(path, blob);
    }
    this.#tree.createFile(path, content ?? '');
    if (this.#source.kind === 'browser') return null;
    return this.#source.apply({ op: 'create', path, type: 'file', content: content ?? '' }, this.#tree);
  }

  /** The tree changed (structure or expansion); `change` is handed to the source. */
  #treeChanged(change) {
    this.#ui.set({ tree: this.#ui.get('tree') + 1 });
    if (change && this.#source) this.#saves.track(this.#source.apply(change, this.#tree));
    this.#saves.flush();
  }
}
