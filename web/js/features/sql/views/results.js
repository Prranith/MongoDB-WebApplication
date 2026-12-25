/**
 * SQL results: summary line and a grid (or JSON) of the returned rows, with
 * copy as CSV; failures with the failing statement.
 */
import { formatDuration, html, on, render } from '../../../core/dom.js';
import { toast } from '../../../ui/toast.js';
import { cellText, summarize } from '../domain/results.js';

let preferredMode = 'table';

const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : cellText(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Rows as CSV text (header first). */
export const toCsv = (columns, rows) => [columns, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');

/**
 * Draw a successful result into `host` (listeners live on `host`; give it a fresh element per run).
 * @param {HTMLElement} host
 * @param {{columns: string[], rows: any[][], rowCount: number, affectedRows: number, operation: string,
 *          statements: number, durationMs: number, truncated: boolean}} result
 * @param {{compact?: boolean}} [options] compact: notebook cell output (no toolbar)
 */
export function renderResult(host, result, { compact = false } = {}) {
  const columns = Array.isArray(result.columns) ? result.columns : [];
  const rows = Array.isArray(result.rows) ? result.rows : [];
  const hasGrid = columns.length > 0;
  const body = (mode) => resultBody(result, columns, rows, mode);
  const summary = summaryMarkup(result);

  if (compact) {
    render(host, html`<div class="sql-result is-compact"><div class="sql-result-bar">${summary}</div>${body('table')}</div>`);
    return;
  }

  render(host, html`<div class="sql-result">
    <div class="sql-result-bar">${summary}
      <span class="sql-result-spacer"></span>
      ${hasGrid ? html`<div class="sql-segmented" role="tablist">${[['table', 'Table'], ['json', 'JSON']].map(([id, label]) => html`
        <button type="button" role="tab" class="sql-seg${id === preferredMode ? ' is-active' : ''}" data-mode="${id}" aria-selected="${String(id === preferredMode)}">${label}</button>`)}</div>
      <button type="button" class="btn btn-ghost btn-sm" data-sql="csv">Copy CSV</button>
      <button type="button" class="btn btn-ghost btn-sm" data-sql="json">Copy JSON</button>` : ''}
    </div>
    <div class="sql-result-body">${body(preferredMode)}</div>
  </div>`);
  bindResultToolbar(host, { columns, rows, body });
}

const rowObjects = (columns, rows) => rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]])));

/** The rows as a grid or as JSON objects, or the "nothing returned" line. */
function resultBody(result, columns, rows, mode) {
  if (!columns.length) return html`<p class="sql-result-empty">${result.operation && result.operation !== 'select' ? 'Done. No rows to show.' : 'No rows returned.'}</p>`;
  if (mode === 'json') return html`<pre class="sql-json">${JSON.stringify(rowObjects(columns, rows), null, 2)}</pre>`;
  return html`<div class="sql-grid-wrap"><table class="sql-grid">
      <thead><tr><th class="sql-grid-index">#</th>${columns.map((c) => html`<th>${c}</th>`)}</tr></thead>
      <tbody>${rows.map((row, i) => html`<tr><td class="sql-grid-index">${i + 1}</td>${row.map((value) => {
        const text = cellText(value);
        return html`<td class="${value === null || value === undefined ? 'sql-null' : typeof value === 'number' ? 'sql-num' : ''}" title="${text}">${text}</td>`;
      })}</tr>`)}</tbody>
    </table>${rows.length === 0 ? html`<p class="sql-result-empty">No rows returned.</p>` : ''}</div>`;
}

const summaryMarkup = (result) => html`<span class="sql-result-summary">${summarize(result)}${Number.isFinite(result.durationMs) ? ` · ${formatDuration(result.durationMs)}` : ''}</span>
    ${result.truncated ? html`<span class="badge sql-result-truncated" title="Raise max results in Settings to see more">truncated</span>` : ''}`;

/** Table/JSON switch (remembered for the next result) and the copy buttons. */
function bindResultToolbar(host, { columns, rows, body }) {
  const copy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} copied`, { kind: 'success', timeout: 1600 });
    } catch {
      toast('Copy failed: the browser blocked clipboard access', { kind: 'error' });
    }
  };
  on(host, 'click', '[data-mode]', (_event, button) => {
    preferredMode = button.dataset.mode;
    host.querySelectorAll('[data-mode]').forEach((b) => {
      b.classList.toggle('is-active', b === button);
      b.setAttribute('aria-selected', String(b === button));
    });
    render(host.querySelector('.sql-result-body'), body(preferredMode));
  });
  on(host, 'click', '[data-sql="csv"]', () => copy(toCsv(columns, rows), 'CSV'));
  on(host, 'click', '[data-sql="json"]', () => copy(JSON.stringify(rowObjects(columns, rows), null, 2), 'JSON'));
}

/**
 * Draw a failure.
 * @param {HTMLElement} host
 * @param {{title: string, message: string, statement?: number|null, line?: number|null, text?: string}} failure
 */
export function renderFailure(host, { title, message, statement = null, line = null, text = '' }) {
  render(host, html`<div class="sql-error" role="alert">
    <div class="sql-error-title">${title}</div>
    <div class="sql-error-message">${message}</div>
    ${statement ? html`<div class="sql-error-where">Statement ${statement}${line ? ` · line ${line}` : ''}</div>` : ''}
    ${text ? html`<pre class="sql-error-statement">${text}</pre>` : ''}
  </div>`);
}
