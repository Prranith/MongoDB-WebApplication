/** Transient status messages ("Saved", "Room not found"). */
import { escapeHtml } from '../core/dom.js';

let host = null;

function ensureHost() {
  if (host?.isConnected) return host;
  host = document.createElement('div');
  host.className = 'toast-stack';
  host.setAttribute('aria-live', 'polite');
  document.body.appendChild(host);
  return host;
}

/**
 * @param {string} message
 * @param {{kind?: 'info'|'success'|'error'|'warning', timeout?: number}} [options]
 */
export function toast(message, { kind = 'info', timeout = 4000 } = {}) {
  const node = document.createElement('div');
  node.className = `toast toast-${kind}`;
  node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  node.innerHTML = `<span class="toast-text">${escapeHtml(message)}</span><button class="toast-close" aria-label="Dismiss">\u00d7</button>`;
  const dismiss = () => {
    node.classList.add('is-leaving');
    setTimeout(() => node.remove(), 200);
  };
  node.querySelector('.toast-close').addEventListener('click', dismiss);
  ensureHost().appendChild(node);
  if (timeout > 0) setTimeout(dismiss, timeout);
  return dismiss;
}

/** Show an error from any source (ApiError or Error) the same way. */
export function toastError(error, fallback = 'Something went wrong') {
  const message = error?.message || fallback;
  const reference = error?.correlationId ? ` (ref ${error.correlationId.slice(0, 8)})` : '';
  return toast(message + reference, { kind: 'error', timeout: 7000 });
}
