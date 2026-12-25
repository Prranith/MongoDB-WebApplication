/**
 * Query results in the console: a summary line, mode buttons, "Expand all"
 * and copy. The documents are drawn by a renderer strategy picked from
 * views/result-renderers.js (tree, table, JSON, nothing matched).
 */
import { formatDuration, html, on, render } from '../../../core/dom.js';
import { toast } from '../../../ui/toast.js';
import { codeFrame } from '../domain/query-error.js';
import { LazyTree, createResultRenderers } from './result-renderers.js';

const EXPAND_ALL_LIMIT = 3000;
const renderers = createResultRenderers();
let preferredMode = 'tree';

const frameMarkup = (result, documents) => html`<div class="mongo-result">
    <div class="mongo-result-bar">
      <span class="mongo-result-summary">${summaryText(result, documents)}</span>
      ${result.truncated ? html`<span class="badge mongo-result-truncated" title="Raise the limit in Settings (max results) to see more">truncated</span>` : ''}
      <span class="mongo-result-spacer"></span>
      <div class="mongo-segmented" role="tablist">${renderers.modes().map(([id, label]) => html`<button type="button" role="tab" class="mongo-seg${id === preferredMode ? ' is-active' : ''}" data-mode="${id}" aria-selected="${String(id === preferredMode)}">${label}</button>`)}</div>
      <button type="button" class="btn btn-ghost btn-sm" data-mongo="expand">Expand all</button>
      <button type="button" class="btn btn-ghost btn-sm" data-mongo="copy">Copy JSON</button>
    </div>
    <div class="mongo-result-body"></div>
  </div>`;

/**
 * Draw a successful result.
 * @param {HTMLElement} host
 * @param {{documents: any[], count: number, operation: string, collection: string, durationMs: number, truncated: boolean}} result
 * @returns {() => void} cleanup
 */
export function renderResult(host, result) {
  const documents = Array.isArray(result.documents) ? result.documents : [];
  const tree = new LazyTree();
  const fill = (details) => tree.fill(details);

  const drawBody = (mode) => {
    tree.reset();
    const renderer = renderers.pick(mode, documents);
    renderer.draw(host.querySelector('.mongo-result-body'), documents, tree);
    if (documents.length) host.querySelector('[data-mongo="expand"]').hidden = !renderer.expandable;
  };

  render(host, frameMarkup(result, documents));
  drawBody(preferredMode);

  const onToggle = (event) => {
    if (event.target instanceof HTMLDetailsElement && event.target.open && event.target.dataset.node) fill(event.target);
  };
  host.addEventListener('toggle', onToggle, true);
  const offs = [
    on(host, 'click', '[data-mode]', (_event, button) => {
      preferredMode = button.dataset.mode;
      selectMode(host, button);
      drawBody(preferredMode);
    }),
    on(host, 'click', '[data-mongo="expand"]', () => expandAll(host, fill)),
    on(host, 'click', '[data-mongo="copy"]', () => copyDocuments(documents)),
  ];
  return () => {
    host.removeEventListener('toggle', onToggle, true);
    offs.forEach((off) => off());
  };
}

function selectMode(host, button) {
  host.querySelectorAll('[data-mode]').forEach((b) => {
    b.classList.toggle('is-active', b === button);
    b.setAttribute('aria-selected', String(b === button));
  });
}

async function copyDocuments(documents) {
  try {
    await navigator.clipboard.writeText(JSON.stringify(documents, null, 2));
    toast('Results copied', { kind: 'success', timeout: 1600 });
  } catch {
    toast('Copy failed: the browser blocked clipboard access', { kind: 'error' });
  }
}

function expandAll(host, fill) {
  let opened = 0;
  let pending = [...host.querySelectorAll('.mongo-tree details')];
  while (pending.length && opened < EXPAND_ALL_LIMIT) {
    const next = [];
    for (const details of pending) {
      if (opened >= EXPAND_ALL_LIMIT) break;
      details.open = true;
      fill(details);
      opened += 1;
      next.push(...details.querySelectorAll(':scope > .mongo-tree-children > details'));
    }
    pending = next;
  }
  if (pending.length) toast(`Expanded the first ${EXPAND_ALL_LIMIT.toLocaleString()} nodes`, { timeout: 2500 });
}

function summaryText(result, documents) {
  const count = Number.isFinite(result.count) ? result.count : documents.length;
  const parts = [`${count.toLocaleString()} ${count === 1 ? 'document' : 'documents'}`];
  if (result.operation) parts.push(result.collection ? `${result.operation} on ${result.collection}` : result.operation);
  if (Number.isFinite(result.durationMs)) parts.push(formatDuration(result.durationMs));
  return parts.join(' · ');
}

/**
 * Draw a failed query: message, position and a code frame with a caret.
 * @param {HTMLElement} host
 * @param {{title: string, message: string, source?: string, at?: {line: number, column: number}|null, editorLine?: number}} failure
 */
export function renderFailure(host, { title, message, source = '', at = null, editorLine = null }) {
  const frame = at ? codeFrame(source, at) : [];
  render(host, html`<div class="mongo-error" role="alert">
    <div class="mongo-error-title">${title}</div>
    <div class="mongo-error-message">${message}</div>
    ${at ? html`<div class="mongo-error-where">Line ${editorLine ?? at.line}, column ${at.column}</div>` : ''}
    ${frame.length ? html`<pre class="mongo-error-frame">${frame.map((row) => html`<span class="mongo-error-row${row.current ? ' is-current' : ''}"><span class="mongo-error-gutter">${String(row.number + ((editorLine ?? at.line) - at.line)).padStart(4)} │ </span>${row.text}</span>
${row.current ? html`<span class="mongo-error-caret">${' '.repeat(7 + frame.caret - 1)}^</span>
` : ''}`)}</pre>` : ''}
  </div>`);
}
