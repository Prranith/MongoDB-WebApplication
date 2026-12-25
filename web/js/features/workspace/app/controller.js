/**
 * WorkspaceController (Facade): the one object views, commands and the
 * WorkbenchApi use. Its public API is stable; each concern lives in one
 * collaborator it composes:
 *
 *   WorkspaceState     the account store, the active FileSource and its FileTree
 *   DocumentTabs       open documents: file lookup, tabs, preview tabs, restore
 *   FileOperations     create / rename / delete / import / edit over the FileSource
 *   SaveScheduler      when edits reach the FileSource, unsaved files, refused writes
 *   SessionState       open tabs, per-file view and console input (per source)
 *   RunHistoryService  run history and its persistence
 *
 * Running files is RunController's (app/run-controller.js). The controller
 * itself only loads an account, switches sources and keeps layout/settings.
 * Contributions hear about file changes through `events`. No DOM here.
 */
import { EventBus } from '../../../core/events.js';
import { Store } from '../../../core/store.js';
import { describeSource } from '../services/sources/file-source.js';
import { DocumentTabs } from './document-tabs.js';
import { FileOperations } from './file-operations.js';
import { RunHistoryService } from './run-history-service.js';
import { SaveScheduler } from './save-scheduler.js';
import { SessionState } from './session-state.js';
import { WorkspaceState } from './workspace-state.js';

export class WorkspaceController {
  /** Internal events: file:changed, file:renamed, file:deleted, active:changed, source:changed, storage:failed */
  events = new EventBus();
  /** UI state views render from. */
  ui = new Store({ tabs: [], active: null, dirty: [], tree: 0, history: 0, layout: {}, settings: {}, running: false,
    source: describeSource(null), reconnect: null });

  #registry;
  #state = new WorkspaceState();
  #saves = new SaveScheduler({
    onDirty: (dirty) => this.ui.set({ dirty }),
    onFailure: (detail) => this.events.emit('storage:failed', detail),
  });
  #session = new SessionState({ openTabs: () => this.ui.state });
  #runs = new RunHistoryService({ onChange: (history) => this.ui.set({ history }) });
  #tabs;
  #files;

  /** @param {{registry: import('../domain/runner-registry.js').RunnerRegistry}} deps */
  constructor({ registry }) {
    this.#registry = registry;
    const shared = { ui: this.ui, events: this.events, state: this.#state, session: this.#session };
    this.#tabs = new DocumentTabs({ ...shared, registry });
    this.#files = new FileOperations({ ...shared, saves: this.#saves, tabs: this.#tabs, runs: this.#runs });
  }

  get tree() { return this.#state.tree; }
  get history() { return this.#runs.history; }
  get store() { return this.#state.store; }
  get source() { return this.#state.source; }
  get accountId() { return this.#state.store?.accountId ?? 'guest'; }

  // ── Account and source ─────────────────────────────────────────────────
  /**
   * Load (or reload, after sign-in/out) everything for one account.
   * @param {import('../services/workspace-store.js').WorkspaceStore} store
   * @param {import('../services/sources/file-source.js').FileSource} source
   * @param {import('../domain/file-tree.js').FileTree} tree  already loaded from `source`
   */
  load(store, source, tree) {
    this.flush();
    this.#state.store = store;
    this.#runs.load(store);
    this.ui.set({ history: this.#runs.version, layout: store.loadLayout(), settings: store.loadSettings(), reconnect: null });
    this.#attach(source, tree);
  }

  /** Switch to another file source (open or close a local folder). */
  useSource(source, tree) {
    this.flush();
    this.#attach(source, tree);
  }

  /** A remembered folder that needs a click to reconnect ({name}), or null. */
  setReconnect(info) { this.ui.set({ reconnect: info ?? null }); }

  // ── Documents and tabs (DocumentTabs) ──────────────────────────────────
  file(path) { return this.#tabs.file(path); }
  activeFile() { return this.#tabs.file(this.ui.get('active')); }
  languageOf(path) { return this.#tabs.languageOf(path); }
  open(path) { return this.#tabs.open(path); }
  close(path) { this.#tabs.close(path); }
  openPreview(preview) { return this.#tabs.openPreview(preview); }

  // ── Files (FileOperations) ─────────────────────────────────────────────
  readBlob(path) { return this.#files.readBlob(path); }
  createFile(path, content) { return this.#files.createFile(path, content); }
  createFolder(path) { return this.#files.createFolder(path); }
  createUniqueFile(name, content, parent = '') { return this.#files.createUniqueFile(name, content, parent); }
  rename(path, newName) { return this.#files.rename(path, newName); }
  remove(path) { return this.#files.remove(path); }
  toggleFolder(path) { this.#files.toggleFolder(path); }
  collapseAll() { this.#files.collapseAll(); }
  updateContent(path, content, source = 'editor') { return this.#files.updateContent(path, content, source); }
  importFiles(files, parent = '') { return this.#files.importFiles(files, parent); }

  /**
   * Persist now (leaving the page, before a run). Returns false if the browser
   * refused synchronously; asynchronous sources report failures as storage:failed.
   */
  flush() { return this.#saves.flush(); }

  /** Ctrl+S: persist and wait for the source (disk writes) to finish. */
  saveNow() { return this.#saves.saveNow(); }

  // ── Per-file session (SessionState) ────────────────────────────────────
  viewFor(path) { return this.#session.viewFor(path, this.#registry.runnerFor(path)); }

  setView(path, view) {
    this.#session.setView(path, view);
    this.events.emit('active:changed', { path: this.ui.get('active'), refreshed: true });
  }

  stdinFor(path) { return this.#session.stdinFor(path); }

  setStdin(path, text) {
    if (path) this.#session.setStdin(path, text);
  }

  // ── Layout and settings (per account) ──────────────────────────────────
  setLayout(patch) {
    const layout = { ...this.ui.get('layout'), ...patch };
    this.ui.set({ layout });
    this.#state.store?.saveLayout(layout);
  }

  setSettings(settings) {
    const { store } = this.#state;
    store?.saveSettings(settings);
    this.ui.set({ settings: store ? store.loadSettings() : settings });
  }

  // ── Run history (RunHistoryService) ────────────────────────────────────
  recordRun(record) { return this.#runs.record(record); }
  toggleFavorite(id) { this.#runs.toggleFavorite(id); }
  removeRun(id) { this.#runs.remove(id); }
  clearHistory(options) { this.#runs.clear(options); }

  #attach(source, tree) {
    const previous = this.#state.source;
    if (previous?.sessionKey === source.sessionKey) {
      for (const row of this.#state.tree.visibleRows({ all: true })) if (row.type === 'folder') tree.setExpanded(row.path, row.expanded);
    }
    if (previous && previous !== source) previous.dispose?.();
    this.#state.source = source;
    this.#state.tree = tree;
    this.#saves.attach(source, tree);
    const { tabs, active } = this.#tabs.restore(this.#state.store, source, tree);
    this.ui.set({ tabs, active, dirty: this.#saves.dirty, tree: this.ui.get('tree') + 1, source: describeSource(source) });
    this.events.emit('source:changed', describeSource(source));
    this.events.emit('active:changed', { path: active });
  }
}
