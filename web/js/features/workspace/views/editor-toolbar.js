/**
 * The bar above the editor: file breadcrumb, the runner's view switch
 * (Editor / Notebook ...) and toggle buttons for docked tools.
 */
import { html, on, raw, render } from '../../../core/dom.js';
import { isPreviewPath } from '../domain/tabs.js';
import { ICONS } from './icons.js';

export class EditorToolbar {
  #breadcrumb;
  #switcher;
  #tools;
  #off;

  /**
   * @param {HTMLElement} host  the .ws-editor-toolbar element
   * @param {{onView: (viewId: string) => void, onToolToggle: (id: string) => void}} handlers
   */
  constructor(host, { onView, onToolToggle }) {
    render(host, html`
      <nav class="ws-breadcrumb" aria-label="File path"></nav>
      <div class="ws-view-switch" role="group" aria-label="Editor view" hidden></div>
      <div class="ws-editor-tools"></div>`);
    this.#breadcrumb = host.querySelector('.ws-breadcrumb');
    this.#switcher = host.querySelector('.ws-view-switch');
    this.#tools = host.querySelector('.ws-editor-tools');
    const offView = on(host, 'click', '[data-view]', (_, button) => onView(button.dataset.view));
    const offTool = on(host, 'click', '[data-tool]', (_, button) => onToolToggle(button.dataset.tool));
    this.#off = () => { offView(); offTool(); };
  }

  /** Path segments of the shown file (or nothing), with a read-only badge. */
  showFile(file) {
    const parts = file ? (isPreviewPath(file.path) ? ['Preview', file.name] : file.path.split('/')) : [];
    render(this.#breadcrumb, html`${parts.map((part, i) => html`
      ${i ? raw('<span class="ws-breadcrumb-sep" aria-hidden="true">›</span>') : ''}<span>${part}</span>`)}
      ${file?.readOnly && !file.binary ? html`<span class="badge">read-only</span>` : ''}`);
  }

  /** The runner's views plus "Editor"; hidden when the runner has none. */
  showViews(views, active) {
    this.#switcher.hidden = !views.length;
    if (!views.length) return;
    render(this.#switcher, html`${[{ id: 'editor', label: 'Editor' }, ...views].map((view) => html`
      <button type="button" class="${view.id === active ? 'is-active' : ''}" data-view="${view.id}" aria-pressed="${String(view.id === active)}">${view.label}</button>`)}`);
  }

  showTools(tools, openId) {
    render(this.#tools, html`${tools.map((tool) => html`
      <button type="button" class="ws-chip-button${tool.id === openId ? ' is-active' : ''}" data-tool="${tool.id}"
              aria-pressed="${String(tool.id === openId)}" title="Toggle ${tool.label}">
        ${tool.icon ? html`<img src="${tool.icon}" alt=""/>` : raw(ICONS.sparkle)}<span>${tool.label}</span>
      </button>`)}`);
  }

  destroy() { this.#off(); }
}
