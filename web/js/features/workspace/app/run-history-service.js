/**
 * RunHistoryService: the account's run history (domain/run-history.js) plus
 * its persistence. Every change is saved through the WorkspaceStore and bumps
 * `version`, which the controller mirrors into its UI store so the History
 * panel re-renders.
 */
import { RunHistory } from '../domain/run-history.js';

export class RunHistoryService {
  #store = null;
  #history = new RunHistory();
  #version = 0;
  #onChange;

  /** @param {{onChange?: (version: number) => void}} [deps]  not called by `load` (part of an account switch) */
  constructor({ onChange = () => {} } = {}) {
    this.#onChange = onChange;
  }

  /** @returns {RunHistory} read it with list() / get(id) */
  get history() { return this.#history; }
  get version() { return this.#version; }

  /** @param {import('../services/workspace-store.js').WorkspaceStore} store */
  load(store) {
    this.#store = store;
    this.#history = new RunHistory(store.loadHistory());
    this.#version += 1;
  }

  record(run) {
    const entry = this.#history.add(run);
    this.#changed();
    return entry;
  }

  toggleFavorite(id) { this.#history.toggleFavorite(id); this.#changed(); }
  remove(id) { this.#history.remove(id); this.#changed(); }
  clear(options) { this.#history.clear(options); this.#changed(); }

  /** Follow renamed files so "open file" still works. @param {Array<{from: string, to: string}>} moves */
  rename(moves) {
    moves.forEach(({ from, to }) => this.#history.renamePath(from, to));
    this.#changed();
  }

  #changed() {
    this.#store?.saveHistory(this.#history);
    this.#version += 1;
    this.#onChange(this.#version);
  }
}
