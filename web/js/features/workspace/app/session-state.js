/**
 * SessionState: what the user had open in one file source (tabs, active file)
 * and, per file, the chosen view and the console input. Stored per source
 * (FileSource.sessionKey) through the WorkspaceStore, so a local folder and
 * the browser workspace each reopen where they were left.
 *
 * The tab list itself lives in the controller's UI store; `openTabs` reads it
 * when the session is saved.
 */
import { storableTabs } from '../domain/tabs.js';

export const MAX_STDIN_CHARS = 64 * 1024;

export class SessionState {
  #openTabs;
  #store = null;
  #key = undefined;
  #views = {};
  #stdin = {};

  /** @param {{openTabs: () => import('../domain/tabs.js').TabState}} deps */
  constructor({ openTabs }) {
    this.#openTabs = openTabs;
  }

  /**
   * Read the session of one source.
   * @param {import('../services/workspace-store.js').WorkspaceStore} store
   * @param {string} [key]  FileSource.sessionKey
   * @returns {import('../domain/tabs.js').TabState} the remembered tabs (they may no longer exist)
   */
  load(store, key) {
    this.#store = store;
    this.#key = key;
    const session = store.loadSession(key);
    this.#views = session.views;
    this.#stdin = session.stdin;
    return { tabs: session.tabs, active: session.active };
  }

  /** The view to show for `path`: the remembered one if its runner still offers it. */
  viewFor(path, runner) {
    const views = runner?.views ?? [];
    const chosen = this.#views[path] ?? runner?.defaultView ?? 'editor';
    return chosen === 'editor' || views.some((view) => view.id === chosen) ? chosen : 'editor';
  }

  setView(path, view) {
    this.#views[path] = view;
    this.save();
  }

  stdinFor(path) { return this.#stdin[path] ?? ''; }

  setStdin(path, text) {
    this.#stdin[path] = String(text ?? '').slice(0, MAX_STDIN_CHARS);
    this.save();
  }

  /** @param {Map<string, string>} moves  old path → new path */
  rename(moves) {
    const remap = (record) => Object.fromEntries(Object.entries(record).map(([key, value]) => [moves.get(key) ?? key, value]));
    this.#views = remap(this.#views);
    this.#stdin = remap(this.#stdin);
  }

  /** @param {Iterable<string>} paths  deleted */
  forget(paths) {
    for (const path of paths) {
      delete this.#views[path];
      delete this.#stdin[path];
    }
  }

  save() {
    this.#store?.saveSession({ ...storableTabs(this.#openTabs()), views: this.#views, stdin: this.#stdin }, this.#key);
  }
}
