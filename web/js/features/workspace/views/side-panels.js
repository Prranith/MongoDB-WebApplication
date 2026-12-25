/**
 * The side bar: one host per panel (Explorer, Databases, History, Guide,
 * Search), each with its own header actions; only the active one is shown.
 */
import { html, render } from '../../../core/dom.js';
import { PANELS } from './activity-bar.js';
import { ExplorerPanel } from './explorer-panel.js';
import { HistoryPanel } from './history-panel.js';
import { SearchPanel } from './search-panel.js';
import { GUIDES_SECTION, SectionsPanel } from './sections-panel.js';

export class SidePanels {
  #regions;
  #panels = {};
  #active = null;

  /**
   * @param {{title: HTMLElement, actions: HTMLElement, body: HTMLElement}} regions
   * @param {{controller: object, registry: object, workbench: object, actions: object,
   *          reveal: (path: string, line: number, column: number) => void}} deps
   */
  constructor(regions, { controller, registry, workbench, actions, reveal }) {
    this.#regions = regions;
    const host = (name) => {
      const body = document.createElement('div');
      body.className = 'ws-panel';
      body.dataset.panel = name;
      body.hidden = true;
      regions.body.appendChild(body);
      const header = document.createElement('div');
      header.className = 'ws-panel-actions';
      header.hidden = true;
      regions.actions.appendChild(header);
      return { body, header };
    };
    const make = (name, create) => {
      const { body, header } = host(name);
      const view = create(body);
      if (view.headerActions) {
        render(header, view.headerActions());
        view.bindHeader(header);
      }
      this.#panels[name] = { view, body, header };
    };
    make('files', (body) => new ExplorerPanel(body, { controller, actions }));
    make('databases', (body) => new SectionsPanel(body, { sections: () => registry.sections('databases'), workbench,
      emptyText: 'No database playgrounds are available on this server.' }));
    make('history', (body) => new HistoryPanel(body, { controller }));
    make('guide', (body) => new SectionsPanel(body, { sections: () => [GUIDES_SECTION, ...registry.sections('guide')], workbench,
      emptyText: 'No guides available.' }));
    make('search', (body) => new SearchPanel(body, { controller, reveal }));
  }

  get active() { return this.#active; }
  get explorer() { return this.#panels.files.view; }

  /** Switch the visible panel (rendering it fresh). */
  show(name) {
    const panel = this.#panels[name] ? name : 'files';
    this.#active = panel;
    this.#regions.title.textContent = PANELS[panel].title;
    for (const [key, { body, header }] of Object.entries(this.#panels)) {
      body.hidden = key !== panel;
      header.hidden = key !== panel;
    }
    this.render(panel);
    if (panel === 'search') this.#panels.search.view.focus();
  }

  /** Re-render one panel, or the active one. */
  render(name = this.#active) {
    const panel = this.#panels[name];
    if (!panel) return;
    if (name === 'search') panel.view.refresh();
    else panel.view.render();
  }

  /** Re-render when files changed: the explorer always, search when visible. */
  filesChanged() {
    this.#panels.files.view.render();
    if (this.#active === 'search') this.#panels.search.view.refresh();
  }

  historyChanged() { this.#panels.history.view.render(); }

  /** Contributions changed; sections mount lazily, so only the visible panel re-renders. */
  sectionsChanged() {
    if (this.#active === 'databases' || this.#active === 'guide') this.render();
  }

  destroy() {
    Object.values(this.#panels).forEach(({ view }) => view.destroy());
    render(this.#regions.body, html``);
    render(this.#regions.actions, html``);
  }
}
