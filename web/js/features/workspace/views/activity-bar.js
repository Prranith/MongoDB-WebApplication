/** Left activity bar: one button per side panel, links to other areas, settings. */
import { html, on, raw, render } from '../../../core/dom.js';
import { ICONS } from './icons.js';

export const PANELS = Object.freeze({
  files: { title: 'Explorer', tip: 'Explorer' },
  databases: { title: 'Database Explorer', tip: 'Database Explorer' },
  history: { title: 'Run History', tip: 'Run History' },
  guide: { title: 'Guides & Snippets', tip: 'Guides & Snippets' },
  search: { title: 'Search', tip: 'Search Workspace' },
});

export class ActivityBar {
  #host;
  #off;

  /**
   * @param {HTMLElement} host
   * @param {{onPanel: (panel: string) => void, onSettings: () => void}} handlers
   */
  constructor(host, { onPanel, onSettings }) {
    this.#host = host;
    this.#off = [
      on(host, 'click', '[data-panel]', (_, button) => onPanel(button.dataset.panel)),
      on(host, 'click', '[data-action=settings]', () => onSettings()),
    ];
  }

  /**
   * @param {{panels: string[], active: string|null, links: Array<{href: string, label: string, icon: string}>}} state
   */
  render({ panels, active, links }) {
    render(this.#host, html`
      ${panels.map((panel) => html`
        <button type="button" class="ws-act-button${panel === active ? ' is-active' : ''}" data-panel="${panel}"
                data-tip="${PANELS[panel].tip}" aria-label="${PANELS[panel].tip}" aria-pressed="${String(panel === active)}">
          ${raw(ICONS[panel])}
        </button>`)}
      ${links.length ? raw('<span class="ws-act-sep" aria-hidden="true"></span>') : ''}
      ${links.map((link) => html`
        <a class="ws-act-button" href="${link.href}" data-tip="${link.label}" aria-label="${link.label}">${raw(ICONS[link.icon])}</a>`)}
      <span class="ws-act-spacer"></span>
      <button type="button" class="ws-act-button" data-action="settings" data-tip="Settings" aria-label="Settings">${raw(ICONS.settings)}</button>`);
  }

  destroy() {
    this.#off.forEach((off) => off());
  }
}
