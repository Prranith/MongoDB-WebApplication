/**
 * A modal for rich content (forms, tables, code) that ui/dialog.js does not
 * cover. Escape, the close button and the backdrop close it; focus returns to
 * where it was.
 */
import { html } from '../../../../core/dom.js';

/**
 * `body` is html`` markup; a plain string would be shown escaped.
 * @param {{title: string, body: string, wide?: boolean, className?: string,
 *          onMount?: (root: HTMLElement, close: (value?: unknown) => void) => (void|(() => void))}} options
 * @returns {{root: HTMLElement, close: (value?: unknown) => void, closed: Promise<unknown>}}
 */
export function openModal({ title, body, wide = false, className = '', onMount }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop exam-modal-backdrop';
  backdrop.innerHTML = html`
    <div class="dialog exam-modal${wide ? ' exam-modal-wide' : ''} ${className}" role="dialog" aria-modal="true" aria-label="${title}">
      <header class="exam-modal-head">
        <h2 class="dialog-title">${title}</h2>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-exam-modal-close aria-label="Close">\u00d7</button>
      </header>
      <div class="exam-modal-body">${body}</div>
    </div>`;
  const root = backdrop.querySelector('.exam-modal');
  const previous = document.activeElement;
  let resolve;
  const closed = new Promise((done) => { resolve = done; });
  let cleanup = null;

  const close = (value = null) => {
    if (!backdrop.isConnected) return;
    document.removeEventListener('keydown', onKey, true);
    try { cleanup?.(); } catch (error) { console.error('[exam] modal cleanup failed', error); }
    backdrop.remove();
    previous?.focus?.();
    resolve(value);
  };
  const onKey = (event) => {
    // Only the top-most dialog (ours or a confirm opened over it) answers Escape.
    const top = [...document.querySelectorAll('.dialog-backdrop')].pop();
    if (event.key === 'Escape' && top === backdrop) {
      event.stopPropagation();
      close(null);
    }
  };
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) close(null);
  });
  backdrop.addEventListener('click', (event) => {
    if (event.target.closest('[data-exam-modal-close]')) close(null);
  });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(backdrop);
  const result = onMount?.(root, close);
  cleanup = typeof result === 'function' ? result : null;
  (root.querySelector('[autofocus]') ?? root.querySelector('input, select, textarea, button:not([data-exam-modal-close])'))?.focus();
  return { root, close, closed };
}
