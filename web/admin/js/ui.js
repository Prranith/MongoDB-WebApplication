/**
 * Markup helpers for console views.
 *
 * Everything here returns a "safe" value made with h`` (a raw() wrapper
 * around the escaping html`` template), so helpers nest freely and any
 * plain value interpolated into them is escaped. Table cell functions may
 * return a plain value (escaped) or an h`` value (trusted markup).
 */
import { html, raw } from '../../js/core/dom.js';
import { DASH, num, tone } from './format.js';

/** Escaping template that returns nestable markup. */
export const h = (strings, ...values) => raw(html(strings, ...values));

/** Replace a host's content with safe markup. */
export function mount(host, markup) {
  if (host) host.innerHTML = html`${markup}`;
  return host;
}

/** Fill the element with `id` inside `root` (no-op when it is gone). */
export function slot(root, id, markup) {
  const target = root?.querySelector(`#${id}`);
  if (target) mount(target, markup);
  return target;
}

/** A status badge; tone defaults to the word's usual tone. */
export const pill = (text, toneName = tone(text)) =>
  h`<span class="pill ${toneName ? `pill-${toneName}` : ''}">${text ?? DASH}</span>`;

/** A KPI tile. `value` and `sub` may be plain or h`` values. */
export const kpi = (label, value, sub = '', toneName = '') => h`
  <div class="card kpi ${toneName ? `kpi-${toneName}` : ''}">
    <div class="kpi-label">${label}</div>
    <div class="kpi-value">${value}</div>
    ${sub === '' ? '' : h`<div class="kpi-sub">${sub}</div>`}
  </div>`;

/** A thin progress bar for a fraction 0..1. */
export function bar(frac, toneName = '') {
  const width = Math.max(0, Math.min(100, (Number(frac) || 0) * 100)).toFixed(1);
  return h`<div class="meter ${toneName ? `meter-${toneName}` : ''}"><i style="width:${width}%"></i></div>`;
}

/** Pretty-printed JSON in a code block. */
export const json = (value) => h`<pre class="code">${JSON.stringify(value ?? null, null, 2)}</pre>`;

/** A definition list from [label, value] pairs (values plain or h``). */
export const kv = (pairs) => h`<dl class="kv">${pairs.map(([k, v]) => h`<dt>${k}</dt><dd>${v ?? DASH}</dd>`)}</dl>`;

/** A muted "nothing here" message. */
export const empty = (text = 'Nothing here yet.') => h`<div class="empty-state">${text}</div>`;

/** A loading placeholder. */
export const loading = (text = 'Loading\u2026') => h`<div class="empty-state"><span class="spinner"></span>${text}</div>`;

/**
 * An error panel. A 503 for a disabled service reads as information, not failure.
 * @param {Error & {status?: number, details?: object}} error
 */
export function errorPanel(error) {
  if (error?.status === 503 && error?.details?.service) {
    return h`<div class="card notice"><b>${error.details.service}</b> service is not enabled in this deployment.
      <div class="muted">${error.message}</div></div>`;
  }
  return h`<div class="card notice notice-bad">${error?.message || 'Something went wrong'}</div>`;
}

/**
 * A table.
 * @param {{h: string, f: (row: any) => any, num?: boolean, wrap?: boolean}[]} cols
 * @param {any[]} rows
 * @param {{empty?: string, rowAttrs?: (row: any) => object}} [options]
 *        rowAttrs: data attributes for a clickable row, e.g. {open: 'user:123'}
 */
export function table(cols, rows, { empty: emptyText = 'Nothing here yet.', rowAttrs } = {}) {
  if (!rows?.length) return empty(emptyText);
  const cls = (c) => [c.num ? 'num' : '', c.wrap ? 'wrap' : ''].join(' ').trim();
  const attrs = (row) => {
    const pairs = Object.entries(rowAttrs?.(row) ?? {});
    return pairs.length ? raw(` class="click" tabindex="0" ${pairs.map(([k, v]) => html`data-${k}="${v}"`).join(' ')}`) : '';
  };
  return h`<div class="table-wrap"><table class="table">
    <thead><tr>${cols.map((c) => h`<th class="${cls(c)}">${c.h}</th>`)}</tr></thead>
    <tbody>${rows.map((row) => h`<tr${attrs(row)}>${cols.map((c) => h`<td class="${cls(c)}">${c.f(row)}</td>`)}</tr>`)}</tbody>
  </table></div>`;
}

/** "Load older" button for a CursorList, or nothing. */
export const moreButton = (list, action = 'more') =>
  (list?.hasMore ? h`<div class="more"><button class="btn btn-sm" data-action="${action}">Load older</button></div>` : '');

/** A "showing N of M" counter. */
export const countLabel = (shown, total, noun = 'rows') =>
  (total === null || total === undefined ? `${num(shown)} ${noun}` : `${num(shown)} of ${num(total)} ${noun}`);

/** A link-like button that opens a detail drawer: data-open="kind:id". */
export const openLink = (kind, id, label = id) =>
  (id ? h`<a href="#" class="link" data-open="${kind}:${id}">${label}</a>` : h`<span class="muted">${DASH}</span>`);

/** Select options with the current value selected. @param {[string, string][]} options */
export const options = (pairs, current) =>
  pairs.map(([value, label]) => h`<option value="${value}" ${String(current) === value ? 'selected' : ''}>${label}</option>`);

/**
 * Tabs: returns markup; bindTabs() wires them. Bodies render lazily.
 * @param {[string, string][]} names [key, label] pairs
 */
export const tabs = (names) => h`<div class="tabs" role="tablist">
  ${names.map(([key, label], i) => h`<button type="button" role="tab" data-tab="${key}" class="${i ? '' : 'active'}">${label}</button>`)}
  </div><div class="tab-body"></div>`;

/**
 * Wire tabs rendered by tabs() inside `root`.
 * @param {HTMLElement} root
 * @param {(key: string) => any} renderTab returns safe markup
 * @returns {() => void} unbind
 */
export function bindTabs(root, renderTab) {
  const bodyOf = () => root.querySelector('.tab-body');
  const show = (key) => {
    root.querySelectorAll('.tabs [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === key));
    mount(bodyOf(), renderTab(key));
  };
  const onClick = (event) => {
    const button = event.target.closest('.tabs [data-tab]');
    if (button && root.contains(button)) show(button.dataset.tab);
  };
  root.addEventListener('click', onClick);
  const first = root.querySelector('.tabs [data-tab]');
  if (first) show(first.dataset.tab);
  return () => root.removeEventListener('click', onClick);
}

/**
 * A renderTab for bindTabs() whose tabs load their data on first view and
 * keep it. Entries without `load` render synchronously.
 * @param {HTMLElement} root the element holding the tabs
 * @param {Record<string, {load?: () => Promise<any>, render: (data: any) => any}>} entries
 * @returns {(key: string) => any} renderTab
 */
export function lazyTabs(root, entries) {
  const loaded = new Map();
  const pending = new Map();
  const active = () => root.querySelector('.tabs [data-tab].active')?.dataset.tab;
  const paint = (key, markup) => {
    if (active() === key) mount(root.querySelector('.tab-body'), markup);
  };
  return (key) => {
    const entry = entries[key];
    if (!entry) return empty();
    if (!entry.load) return entry.render();
    if (loaded.has(key)) return entry.render(loaded.get(key));
    if (!pending.has(key)) {
      pending.set(key, entry.load().then((data) => {
        loaded.set(key, data);
        paint(key, entry.render(data));
      }, (error) => {
        if (error?.name !== 'AbortError') paint(key, errorPanel(error));
      }).finally(() => pending.delete(key)));
    }
    return loading();
  };
}
