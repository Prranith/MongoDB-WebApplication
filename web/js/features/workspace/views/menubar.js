/**
 * Title-bar menus (File, Edit, View, Run, Terminal, Help) plus the Run/Stop
 * and Console buttons. Items come from the shared command list.
 */
import { html, on, raw, render } from '../../../core/dom.js';
import { MENUS } from '../app/commands.js';
import { ICONS } from './icons.js';

export class Menubar {
  #host;
  #commands;
  #open = null;
  #off = [];

  /**
   * @param {HTMLElement} host
   * @param {{commands: () => import('../app/commands.js').Command[]}} options
   */
  constructor(host, { commands }) {
    this.#host = host;
    this.#commands = commands;
    host.setAttribute('role', 'menubar');
    render(host, html`
      <div class="ws-menus">
        ${MENUS.map((menu) => html`
          <div class="ws-menu" data-menu="${menu}">
            <button type="button" class="ws-menu-button" aria-haspopup="true" aria-expanded="false">${menu}</button>
            <div class="ws-menu-dropdown" role="menu" hidden></div>
          </div>`)}
      </div>
      <div class="ws-menubar-actions">
        <button type="button" class="ws-run-button" data-command="run.toggle" data-rate-limited title="Run (Ctrl+Enter)" hidden>
          <span class="ws-run-icon">${raw(ICONS.run)}</span><span class="ws-run-label">Run</span>
        </button>
        <button type="button" class="ws-chip-button" data-command="console.toggle" title="Toggle console (Ctrl+\`)" hidden>
          ${raw(ICONS.console)}<span>Console</span>
        </button>
      </div>`);

    this.#off.push(
      on(host, 'click', '.ws-menu-button', (event, button) => {
        event.stopPropagation();
        const menu = button.parentElement.dataset.menu;
        this.#toggle(this.#open === menu ? null : menu);
      }),
      on(host, 'mouseover', '.ws-menu-button', (_, button) => {
        if (this.#open && this.#open !== button.parentElement.dataset.menu) this.#toggle(button.parentElement.dataset.menu);
      }),
      on(host, 'click', '[data-command-id]', (event, item) => {
        event.stopPropagation();
        this.#toggle(null);
        this.#commands().find((c) => c.id === item.dataset.commandId)?.run();
      }),
    );
    const outside = (event) => { if (!host.contains(event.target)) this.#toggle(null); };
    const escape = (event) => { if (event.key === 'Escape' && this.#open) this.#toggle(null); };
    document.addEventListener('click', outside);
    document.addEventListener('keydown', escape);
    this.#off.push(() => document.removeEventListener('click', outside), () => document.removeEventListener('keydown', escape));
  }

  /** Reflect run state and whether the active file can run at all. */
  update({ runnable, running, consoleOpen }) {
    const run = this.#host.querySelector('.ws-run-button');
    run.hidden = !runnable;
    run.classList.toggle('is-running', running);
    run.title = running ? 'Stop (Shift+F5)' : 'Run (Ctrl+Enter)';
    run.querySelector('.ws-run-icon').innerHTML = running ? ICONS.stop : ICONS.run;
    run.querySelector('.ws-run-label').textContent = running ? 'Stop' : 'Run';
    const consoleButton = this.#host.querySelector('[data-command="console.toggle"]');
    consoleButton.hidden = !runnable;
    consoleButton.classList.toggle('is-active', Boolean(consoleOpen));
  }

  /** Buttons outside the menus dispatch through the page. */
  onAction(handler) {
    this.#off.push(on(this.#host, 'click', '[data-command]', (event, button) => handler(button.dataset.command)));
  }

  destroy() {
    this.#off.forEach((off) => off());
  }

  #toggle(menu) {
    this.#open = menu;
    for (const element of this.#host.querySelectorAll('.ws-menu')) {
      const isOpen = element.dataset.menu === menu;
      element.classList.toggle('is-open', isOpen);
      element.querySelector('.ws-menu-button').setAttribute('aria-expanded', String(isOpen));
      const dropdown = element.querySelector('.ws-menu-dropdown');
      dropdown.hidden = !isOpen;
      if (isOpen) this.#fill(dropdown, element.dataset.menu);
    }
  }

  #fill(dropdown, menu) {
    const items = this.#commands().filter((command) => command.menu === menu);
    render(dropdown, html`${items.map((command, index) => html`
      ${command.separatorBefore && index > 0 ? raw('<div class="ws-menu-sep" role="separator"></div>') : ''}
      <button type="button" class="ws-menu-item" role="menuitem" data-command-id="${command.id}"
              ${command.enabled && !command.enabled() ? raw('disabled') : ''}>
        <span>${command.label}</span>${command.key ? html`<kbd>${command.key}</kbd>` : ''}
      </button>`)}`);
  }
}
