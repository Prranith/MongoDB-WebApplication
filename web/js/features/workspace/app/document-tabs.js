/**
 * DocumentTabs: open documents. It resolves a path to the file runners and
 * views see (tree entries and read-only preview tabs), and owns the tab list
 * use cases: open, close, preview tabs, follow renames, restore a source's
 * remembered tabs. Part of the WorkspaceController facade; no DOM.
 */
import { previewKindFor } from '../domain/file-kinds.js';
import { languageForPath } from '../domain/languages.js';
import { basename, normalizePath } from '../domain/paths.js';
import { isPreviewPath, previewPath, renamedTabs, restoredTabs, withoutTab, withTab } from '../domain/tabs.js';

export class DocumentTabs {
  #ui;
  #events;
  #state;
  #session;
  #registry;
  /** Read-only preview tabs by path. */
  #previews = new Map();

  /**
   * @param {object} deps
   * @param {import('../../../core/store.js').Store} deps.ui
   * @param {import('../../../core/events.js').EventBus} deps.events
   * @param {import('./workspace-state.js').WorkspaceState} deps.state
   * @param {import('./session-state.js').SessionState} deps.session
   * @param {import('../domain/runner-registry.js').RunnerRegistry} deps.registry
   */
  constructor({ ui, events, state, session, registry }) {
    this.#ui = ui;
    this.#events = events;
    this.#state = state;
    this.#session = session;
    this.#registry = registry;
  }

  /** A file as runners and views see it, or null. */
  file(path) {
    if (!path) return null;
    const preview = this.#previews.get(path);
    if (preview) return { ...preview };
    const entry = this.#state.tree.get(path);
    if (!entry || entry.type !== 'file') return null;
    const binary = Boolean(entry.binary);
    return { path: entry.path, name: basename(entry.path), content: entry.content, language: this.languageOf(entry.path),
      readOnly: binary || !this.#state.writable(), binary, size: entry.size, previewKind: binary ? previewKindFor(entry.path) ?? 'binary' : null };
  }

  /** Editor language: the runner's override, else from the extension. */
  languageOf(path) {
    return this.#previews.get(path)?.language ?? this.#registry.runnerFor(path)?.language ?? languageForPath(path);
  }

  open(path) {
    const target = isPreviewPath(path) ? path : normalizePath(path);
    if (!this.file(target)) return false;
    if (!isPreviewPath(target)) this.#state.tree.reveal(target);
    this.#ui.set({ tabs: withTab(this.#ui.get('tabs'), target), active: target, tree: this.#ui.get('tree') + 1 });
    this.#session.save();
    this.#events.emit('active:changed', { path: target });
    return true;
  }

  close(path) {
    const next = withoutTab(this.#ui.state, path);
    if (!next) return;
    if (isPreviewPath(path)) this.#previews.delete(path);
    this.#ui.set({ tabs: next.tabs, active: next.active });
    this.#session.save();
    if (next.wasActive) this.#events.emit('active:changed', { path: next.active });
  }

  /** Close the tabs of removed files. */
  closeRemoved(paths) {
    const gone = new Set(paths);
    for (const tab of this.#ui.get('tabs').filter((t) => gone.has(t))) this.close(tab);
  }

  /** Read-only tab for generated content (collection samples...). */
  openPreview({ id, title, content, language = 'json' }) {
    const path = previewPath(id);
    this.#previews.set(path, { path, name: title || id, content: String(content ?? ''), language, readOnly: true, binary: false });
    if (this.#ui.get('active') === path) this.#events.emit('active:changed', { path, refreshed: true });
    else this.open(path);
    return path;
  }

  /** The tab-list patch after files moved (old path → new path); the caller publishes it. */
  renamed(moves) { return renamedTabs(this.#ui.state, moves); }

  /**
   * Forget preview tabs and read the tabs remembered for a newly attached source.
   * @returns {{tabs: string[], active: string|null}} only tabs whose files exist in `tree`
   */
  restore(store, source, tree) {
    this.#previews.clear();
    return restoredTabs(this.#session.load(store, source.sessionKey), (path) => tree.isFile(path));
  }
}
