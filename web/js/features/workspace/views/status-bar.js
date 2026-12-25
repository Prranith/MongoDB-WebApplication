/** Bottom status bar: storage/account, run state, cursor, language, shortcuts. */
import { formatDuration, html, on, render } from '../../../core/dom.js';

export class StatusBar {
  #host;
  #off;

  /** @param {HTMLElement} host @param {{onPalette: () => void, onLanguage: () => void}} handlers */
  constructor(host, { onPalette, onLanguage }) {
    this.#host = host;
    render(host, html`
      <span class="ws-sb-item ws-sb-storage" title="Files are kept in this browser, per account"></span>
      <span class="ws-sb-item ws-sb-run" aria-live="polite"></span>
      <span class="ws-sb-spacer"></span>
      <span class="ws-sb-item ws-sb-time"></span>
      <span class="ws-sb-item ws-sb-pos"></span>
      <button type="button" class="ws-sb-item ws-sb-lang" title="Language of the active file"></button>
      <button type="button" class="ws-sb-item" data-sb="palette" title="Command palette (Ctrl+K)">Ctrl+K</button>`);
    this.#off = [
      on(host, 'click', '[data-sb=palette]', () => onPalette()),
      on(host, 'click', '.ws-sb-lang', () => onLanguage()),
    ];
  }

  setStorage(text) { this.#host.querySelector('.ws-sb-storage').textContent = text; }

  /** @param {string} text @param {number} [durationMs] */
  setRunState(text, durationMs) {
    this.#host.querySelector('.ws-sb-run').textContent = text ?? '';
    if (Number.isFinite(durationMs)) this.#host.querySelector('.ws-sb-time').textContent = formatDuration(durationMs);
  }

  setCursor(cursor) {
    this.#host.querySelector('.ws-sb-pos').textContent = cursor ? `Ln ${cursor.line + 1}, Col ${cursor.ch + 1}` : '';
  }

  /** @param {{label: string, detail?: string, state?: string}|null} info */
  setLanguage(info) {
    const button = this.#host.querySelector('.ws-sb-lang');
    button.hidden = !info;
    button.textContent = info?.label ?? '';
    button.title = info?.detail ?? 'Language of the active file';
    button.dataset.state = info?.state ?? '';
  }

  destroy() {
    this.#off.forEach((off) => off());
  }
}
