/**
 * RunnerRegistry: the "workspace.runners" extension point (see README.md).
 *
 * Features plug into the IDE here instead of the workspace knowing about
 * MongoDB, SQL or compilers:
 *   - runners       run a file type (".mongodb", ".sql", ".py"...)
 *   - sections      side-panel contributions ("databases" explorer, "guide" snippets)
 *   - tools         right-docked panels next to the editor (the AI assistant)
 *
 * Pure: no DOM. The workspace page reads it and re-renders on change.
 */

import { SECTION_SLOTS } from '../../../contracts/workspace.js';

export { SECTION_SLOTS };

/**
 * @typedef {import('../../../contracts/workspace.js').Runner} Runner
 * @typedef {import('../../../contracts/workspace.js').Section} Section
 * @typedef {import('../../../contracts/workspace.js').Tool} Tool
 */

const byOrder = (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id);

export class RunnerRegistry {
  /** @type {Runner[]} */
  #runners = [];
  /** @type {Map<string, Section[]>} */
  #sections = new Map(SECTION_SLOTS.map((slot) => [slot, []]));
  /** @type {Tool[]} */
  #tools = [];
  #listeners = new Set();
  #workbench = null;

  /** Give runners the WorkbenchApi (their attach() hook runs now or on registration). */
  setWorkbench(workbench) {
    this.#workbench = workbench;
    for (const runner of this.#runners) if (typeof runner.attach === 'function') runner.attach(workbench);
  }

  /**
   * Register a runner for one or more file extensions.
   * @param {Runner} runner
   * @returns {() => void} unregister
   */
  register(runner) {
    if (!runner?.id || typeof runner.run !== 'function') throw new Error('A runner needs an id and run(file, ctx)');
    const extensions = (runner.extensions ?? []).map((ext) => String(ext).toLowerCase().replace(/^\./, ''));
    if (!extensions.length) throw new Error(`Runner "${runner.id}" handles no extensions`);
    if (this.#runners.some((r) => r.id === runner.id)) throw new Error(`Runner "${runner.id}" is already registered`);
    for (const ext of extensions) {
      const owner = this.#runners.find((r) => r.extensions.includes(ext));
      if (owner) throw new Error(`.${ext} files already run with "${owner.id}"`);
    }
    const entry = Object.freeze({ ...runner, extensions: Object.freeze(extensions), views: Object.freeze([...(runner.views ?? [])]) });
    this.#runners.push(entry);
    if (typeof entry.attach === 'function' && this.#workbench) entry.attach(this.#workbench);
    this.#changed();
    return () => this.#remove(this.#runners, entry);
  }

  /** The runner for a path, or null when the file only opens as a plain editor. */
  runnerFor(path) {
    const name = String(path ?? '').split('/').pop() ?? '';
    const dot = name.lastIndexOf('.');
    if (dot <= 0) return null;
    const ext = name.slice(dot + 1).toLowerCase();
    return this.#runners.find((runner) => runner.extensions.includes(ext)) ?? null;
  }

  runners() { return [...this.#runners]; }

  /**
   * Contribute a section to a side panel ("databases" or "guide").
   * @param {'databases'|'guide'} slot
   * @param {Section} section
   */
  addSection(slot, section) {
    if (!this.#sections.has(slot)) throw new Error(`Unknown section slot "${slot}" (use ${SECTION_SLOTS.join(', ')})`);
    if (!section?.id || typeof section.mount !== 'function') throw new Error('A section needs an id and mount(host, workbench)');
    const entry = Object.freeze({ ...section });
    this.#sections.get(slot).push(entry);
    this.#changed();
    return () => this.#remove(this.#sections.get(slot), entry);
  }

  sections(slot) { return [...(this.#sections.get(slot) ?? [])].sort(byOrder); }

  /** Add a right-docked tool panel (e.g. the AI assistant). */
  addTool(tool) {
    if (!tool?.id || typeof tool.mount !== 'function') throw new Error('A tool needs an id and mount(host, workbench)');
    if (this.#tools.some((t) => t.id === tool.id)) throw new Error(`Tool "${tool.id}" is already registered`);
    const entry = Object.freeze({ ...tool });
    this.#tools.push(entry);
    this.#changed();
    return () => this.#remove(this.#tools, entry);
  }

  tools() { return [...this.#tools].sort(byOrder); }

  /** Be told when anything is registered or removed; returns unsubscribe. */
  onChange(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #remove(list, entry) {
    const index = list.indexOf(entry);
    if (index >= 0) {
      list.splice(index, 1);
      this.#changed();
    }
  }

  #changed() {
    for (const listener of [...this.#listeners]) {
      try { listener(); } catch (error) { console.error('[workspace.runners] listener failed', error); }
    }
  }
}
