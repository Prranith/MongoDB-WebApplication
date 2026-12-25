/** Small DOM helpers shared by every feature. */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

const RAW = Symbol('raw');

/**
 * Markup that is already safe. It behaves like a string (innerHTML, +, trim…)
 * and is inserted unescaped when nested inside another html`` template.
 */
class SafeHtml extends String {
  get [RAW]() { return this.toString(); }
}

const asMarkup = (value) => (value != null && value[RAW] !== undefined ? value[RAW] : escapeHtml(value));

/**
 * Tagged template that escapes interpolations: html`<b>${name}</b>`.
 * Nested html`` results and arrays of them are kept as markup:
 *   html`<ul>${items.map((item) => html`<li>${item}</li>`)}</ul>`
 * Wrap other trusted markup with raw() to insert it unescaped.
 */
export function html(strings, ...values) {
  const out = strings.reduce((acc, chunk, i) => {
    if (i === 0) return chunk;
    const value = values[i - 1];
    const text = Array.isArray(value) ? value.map(asMarkup).join('') : asMarkup(value);
    return acc + text + chunk;
  }, '');
  return new SafeHtml(out);
}

/** Mark trusted markup (e.g. from a sanitiser) so html`` inserts it unescaped. */
export const raw = (markup) => new SafeHtml(String(markup ?? ''));

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** Replace a host's content with markup; returns the host. */
export function render(host, markup) {
  host.innerHTML = String(markup ?? '');
  return host;
}

/** Delegated event listener: on(root, 'click', '[data-action=run]', handler). */
export function on(root, type, selector, handler) {
  const listener = (event) => {
    const target = event.target.closest?.(selector);
    if (target && root.contains(target)) handler(event, target);
  };
  root.addEventListener(type, listener);
  return () => root.removeEventListener(type, listener);
}

export function formatDateTime(iso, options = {}) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', ...options });
}

export function formatDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return ms < 10000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

export function debounce(fn, wait = 200) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}
