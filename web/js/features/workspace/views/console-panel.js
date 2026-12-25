/**
 * The console under the editor: Output / Input (stdin) / Logs tabs, a status
 * line with progress, timing and counts, zoom, clear and close. Runners draw
 * into it through the RunConsole object returned by begin().
 */
import { formatDuration, html, on, raw, render } from '../../../core/dom.js';
import { ICONS } from './icons.js';

const ZOOM_MIN = 0.6;
const ZOOM_MAX = 2.4;

export class ConsolePanel {
  #host;
  #handlers;
  #zoom = 1;
  #hasInput = false;
  #tab = 'output';
  #off = [];

  /**
   * @param {HTMLElement} host
   * @param {{onClose: () => void, onStdin: (text: string) => void, onZoom: (zoom: number) => void}} handlers
   */
  constructor(host, handlers) {
    this.#host = host;
    this.#handlers = handlers;
    render(host, html`
      <header class="ws-console-head">
        <div class="ws-console-tabs" role="tablist">
          <button type="button" role="tab" class="ws-console-tab" data-tab="input" hidden>Input</button>
          <button type="button" role="tab" class="ws-console-tab is-active" data-tab="output">Output</button>
          <button type="button" role="tab" class="ws-console-tab" data-tab="logs">Logs</button>
        </div>
        <div class="ws-console-status" role="status"><span class="ws-console-status-text">Ready</span><div class="ws-console-progress"></div></div>
        <div class="ws-console-meta">
          <span class="ws-console-time"></span><span class="ws-console-count"></span>
          <button type="button" class="ws-icon-button" data-console="zoom-out" title="Zoom out (Ctrl+-)" aria-label="Zoom out">${raw(ICONS.minus)}</button>
          <button type="button" class="ws-icon-button" data-console="zoom-in" title="Zoom in (Ctrl+=)" aria-label="Zoom in">${raw(ICONS.plus)}</button>
          <button type="button" class="ws-icon-button" data-console="clear" title="Clear (Ctrl+L)" aria-label="Clear console">${raw(ICONS.clear)}</button>
          <button type="button" class="ws-icon-button" data-console="close" title="Close panel (Ctrl+\`)" aria-label="Close console">${raw(ICONS.close)}</button>
        </div>
      </header>
      <div class="ws-console-body">
        <div class="ws-console-view" data-view="input" data-ws-stdin hidden>
          <p class="ws-console-hint">stdin: type everything the program reads (one value per line), then Run (Ctrl+Enter).</p>
          <textarea class="ws-stdin" spellcheck="false" autocomplete="off" aria-label="Program input (stdin)"></textarea>
        </div>
        <div class="ws-console-view" data-view="output"><p class="ws-console-placeholder">Run a file (Ctrl+Enter) to see its output here.</p></div>
        <div class="ws-console-view ws-console-logs" data-view="logs" hidden><p class="ws-console-placeholder">Execution diagnostics appear here.</p></div>
      </div>`);

    const stdin = host.querySelector('.ws-stdin');
    this.#off.push(
      on(host, 'click', '[data-tab]', (_, button) => this.show(button.dataset.tab)),
      on(host, 'click', '[data-console]', (_, button) => this.#onAction(button.dataset.console)),
      on(host, 'input', '.ws-stdin', () => {
        this.#markInput();
        handlers.onStdin(stdin.value);
      }),
    );
    const wheel = (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      this.setZoom(this.#zoom * Math.exp(-event.deltaY * 0.01));
    };
    host.addEventListener('wheel', wheel, { passive: false });
    this.#off.push(() => host.removeEventListener('wheel', wheel));
  }

  /** Configure for the active file's runner. */
  configure({ stdin = false, stdinText = '' } = {}) {
    this.#hasInput = stdin;
    this.#host.querySelector('[data-tab=input]').hidden = !stdin;
    this.#host.querySelector('.ws-stdin').value = stdinText;
    this.#markInput();
    if (!stdin && this.#tab === 'input') this.show('output');
  }

  /** Prepare for a run and hand the runner its console. */
  begin({ stdin = '' } = {}) {
    const output = this.#host.querySelector('[data-view=output]');
    const logs = this.#host.querySelector('[data-view=logs]');
    output.replaceChildren();
    logs.replaceChildren();
    this.#host.querySelector('.ws-console-progress').replaceChildren();
    this.setMeta({});
    this.show('output');
    this.status('Running…', 'running');
    const self = this;
    return Object.freeze({
      output,
      progressHost: this.#host.querySelector('.ws-console-progress'),
      stdin,
      setStatus: (text, kind = 'info') => self.status(text, kind),
      setMeta: (meta) => self.setMeta(meta),
      log: (line, kind = 'info') => self.log(line, kind),
      show: (tab) => self.show(tab),
    });
  }

  status(text, kind = 'info') {
    const status = this.#host.querySelector('.ws-console-status');
    status.dataset.kind = kind;
    status.querySelector('.ws-console-status-text').textContent = text;
  }

  setMeta({ durationMs, count, label } = {}) {
    this.#host.querySelector('.ws-console-time').textContent = Number.isFinite(durationMs) ? formatDuration(durationMs) : '';
    this.#host.querySelector('.ws-console-count').textContent = label ?? (Number.isFinite(count) ? `${count} result${count === 1 ? '' : 's'}` : '');
  }

  log(line, kind = 'info') {
    const logs = this.#host.querySelector('[data-view=logs]');
    logs.querySelector('.ws-console-placeholder')?.remove();
    if (logs.lastElementChild?.textContent === line) return;
    const row = document.createElement('div');
    row.className = `ws-log-line is-${kind}`;
    row.textContent = line;
    logs.appendChild(row);
    logs.scrollTop = logs.scrollHeight;
  }

  show(tab) {
    const target = tab === 'input' && !this.#hasInput ? 'output' : tab;
    this.#tab = target;
    for (const button of this.#host.querySelectorAll('[data-tab]')) {
      button.classList.toggle('is-active', button.dataset.tab === target);
      button.setAttribute('aria-selected', String(button.dataset.tab === target));
    }
    for (const view of this.#host.querySelectorAll('.ws-console-view')) view.hidden = view.dataset.view !== target;
    if (target === 'input') this.#host.querySelector('.ws-stdin').focus({ preventScroll: true });
  }

  clear() {
    render(this.#host.querySelector('[data-view=output]'), html`<p class="ws-console-placeholder">Console cleared.</p>`);
    render(this.#host.querySelector('[data-view=logs]'), html`<p class="ws-console-placeholder">Execution diagnostics appear here.</p>`);
    this.#host.querySelector('.ws-console-progress').replaceChildren();
    this.setMeta({});
    this.status('Ready');
  }

  setZoom(value) {
    this.#zoom = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(value) || 1)) * 100) / 100;
    this.#host.style.setProperty('--ws-console-zoom', String(this.#zoom));
    this.#handlers.onZoom(this.#zoom);
  }

  /** Ctrl +/-/0 while the pointer or focus is in the console. */
  handleZoomKey(event) {
    if (!(this.#host.matches(':hover') || this.#host.contains(document.activeElement))) return false;
    const steps = { '+': 0.1, '=': 0.1, '-': -0.1, _: -0.1 };
    if (event.key === '0') this.setZoom(1);
    else if (event.key in steps) this.setZoom(this.#zoom + steps[event.key]);
    else return false;
    event.preventDefault();
    return true;
  }

  destroy() {
    this.#off.forEach((off) => off());
  }

  #markInput() {
    this.#host.querySelector('[data-tab=input]').classList.toggle('has-input', Boolean(this.#host.querySelector('.ws-stdin').value.trim()));
  }

  /** Toolbar action -> handler. */
  #actions = {
    'zoom-in': () => this.setZoom(this.#zoom + 0.1),
    'zoom-out': () => this.setZoom(this.#zoom - 0.1),
    clear: () => this.clear(),
    close: () => this.#handlers.onClose(),
  };

  #onAction(action) {
    if (Object.hasOwn(this.#actions, action)) this.#actions[action]();
  }
}
