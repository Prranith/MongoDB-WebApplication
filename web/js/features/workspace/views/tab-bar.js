/** Editor tabs: open files, active state, unsaved dot, close (also middle-click). */
import { html, on, render } from '../../../core/dom.js';
import { iconForPath } from '../domain/languages.js';
import { isPreviewPath } from '../domain/tabs.js';

export class TabBar {
  #host;
  #controller;
  #off;

  /** @param {HTMLElement} host @param {{controller: import('../app/controller.js').WorkspaceController}} deps */
  constructor(host, { controller }) {
    this.#host = host;
    this.#controller = controller;
    this.#off = [
      on(host, 'click', '[data-tab]', (event, tab) => {
        if (event.target.closest('[data-close]')) controller.close(tab.dataset.tab);
        else controller.open(tab.dataset.tab);
      }),
      on(host, 'auxclick', '[data-tab]', (event, tab) => { if (event.button === 1) controller.close(tab.dataset.tab); }),
      on(host, 'keydown', '[data-tab]', (event, tab) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); controller.open(tab.dataset.tab); }
        if (event.key === 'Delete') controller.close(tab.dataset.tab);
      }),
    ];
  }

  render() {
    const { tabs, active, dirty } = this.#controller.ui.state;
    const unsaved = new Set(dirty);
    render(this.#host, html`${tabs.map((path) => {
      const file = this.#controller.file(path);
      if (!file) return '';
      const isActive = path === active;
      const generated = isPreviewPath(path);
      return html`
        <div class="ws-tab${isActive ? ' is-active' : ''}${generated ? ' is-preview' : ''}" role="tab" tabindex="${isActive ? '0' : '-1'}"
             aria-selected="${String(isActive)}" data-tab="${path}" title="${generated ? `${file.name} (read-only preview)` : path}">
          <img class="ws-file-icon" src="${iconForPath(file.name)}" alt=""/>
          <span class="ws-tab-label">${file.name}</span>
          ${unsaved.has(path) ? html`<span class="ws-dirty-dot" aria-label="Unsaved"></span>` : ''}
          <button type="button" class="ws-tab-close" data-close aria-label="Close ${file.name}">×</button>
        </div>`;
    })}`);
    this.#host.querySelector('.ws-tab.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  destroy() {
    this.#off.forEach((off) => off());
  }
}
