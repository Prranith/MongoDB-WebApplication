/** Editor and execution settings (font, size, tab width, max results). */
import { html, render } from '../../../core/dom.js';
import { sanitizeSettings } from '../services/workspace-store.js';

const FONTS = [
  ["'JetBrains Mono'", 'JetBrains Mono'],
  ["'Fira Code'", 'Fira Code'],
  ['Consolas', 'Consolas'],
  ["'Courier New'", 'Courier New'],
  ['Monaco', 'Monaco'],
  ['monospace', 'Monospace (system)'],
];

/**
 * @param {ReturnType<typeof sanitizeSettings>} current
 * @returns {Promise<ReturnType<typeof sanitizeSettings>|null>} the saved settings, or null when cancelled
 */
export function openSettingsDialog(current) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    backdrop.dataset.wsKeys = 'local';
    const option = (value, label, selected) => html`<option value="${value}" ${selected ? 'selected' : ''}>${label}</option>`;
    render(backdrop, html`
      <form class="dialog ws-settings" role="dialog" aria-modal="true" aria-labelledby="ws-settings-title">
        <h2 id="ws-settings-title" class="dialog-title">Settings</h2>
        <label class="field"><span class="field-label">Editor font</span>
          <select class="select" name="fontFamily">${FONTS.map(([value, label]) => option(value, label, value === current.fontFamily))}</select>
        </label>
        <div class="field"><span class="field-label">Editor font size</span>
          <div class="ws-settings-row">
            <input class="input" type="number" name="fontSize" min="8" max="40" step="0.5" value="${current.fontSize}" aria-label="Font size"/>
            <select class="select" name="fontUnit" aria-label="Unit">${option('px', 'px', current.fontUnit === 'px')}${option('pt', 'pt', current.fontUnit === 'pt')}</select>
          </div>
        </div>
        <label class="field"><span class="field-label">Tab width</span>
          <select class="select" name="tabWidth">${[2, 4, 8].map((n) => option(n, `${n} spaces`, n === current.tabWidth))}</select>
        </label>
        <label class="field"><span class="field-label">Max query results</span>
          <input class="input" type="number" name="maxResults" min="1" max="1000" value="${current.maxResults}"/>
          <span class="field-hint">Documents or rows returned per MongoDB/SQL run (1–1000).</span>
        </label>
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" data-cancel>Cancel</button>
          <button type="submit" class="btn btn-primary">Save</button>
        </div>
      </form>`);
    const form = backdrop.querySelector('form');
    const previousFocus = document.activeElement;
    const close = (value) => {
      backdrop.remove();
      previousFocus?.focus?.();
      resolve(value);
    };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      close(sanitizeSettings(Object.fromEntries(new FormData(form))));
    });
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop || event.target.closest('[data-cancel]')) close(null);
    });
    backdrop.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(null); } });
    document.body.appendChild(backdrop);
    form.querySelector('select')?.focus();
  });
}
