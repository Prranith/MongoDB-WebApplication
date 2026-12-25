/**
 * The side drawer that shows one record (user, exam, meeting, job).
 *
 * Only one record is open at a time. Each open() gets a fresh AbortSignal and
 * a cleanup list; both are released when the drawer closes or another record
 * replaces it, so late responses never paint into the wrong record.
 */
import { mount } from './ui.js';

export class Drawer {
  #root;
  #title;
  #body;
  #controller = null;
  #cleanups = [];
  #previousFocus = null;
  #onClose;

  /**
   * @param {HTMLElement} root the #drawer element from index.html
   * @param {{onClose?: () => void}} [options] called after the drawer closes
   */
  constructor(root, { onClose } = {}) {
    this.#root = root;
    this.#onClose = onClose;
    this.#title = root.querySelector('[data-drawer-title]');
    this.#body = root.querySelector('[data-drawer-body]');
    root.addEventListener('click', (event) => {
      if (event.target === root || event.target.closest('[data-drawer-close]')) this.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.isOpen && !document.querySelector('.dialog-backdrop')) this.close();
    });
  }

  get isOpen() {
    return !this.#root.hidden;
  }

  /** The drawer body element (for delegated listeners). */
  get body() {
    return this.#body;
  }

  /**
   * Open (or replace) the drawer.
   * @param {string} title
   * @param {*} markup safe markup for the body
   * @returns {{signal: AbortSignal, body: HTMLElement, onClose: (fn: () => void) => void}}
   */
  open(title, markup) {
    this.#release();
    this.#controller = new AbortController();
    this.setTitle(title);
    mount(this.#body, markup);
    if (!this.isOpen) {
      this.#previousFocus = document.activeElement;
      this.#root.hidden = false;
      this.#root.querySelector('[data-drawer-close]')?.focus();
    }
    this.#body.scrollTop = 0;
    return {
      signal: this.#controller.signal,
      body: this.#body,
      onClose: (fn) => this.#cleanups.push(fn),
    };
  }

  setTitle(title) {
    this.#title.textContent = title;
  }

  /** Replace the body markup of the open record. */
  render(markup) {
    mount(this.#body, markup);
  }

  close() {
    if (!this.isOpen) return;
    this.#release();
    this.#root.hidden = true;
    this.#body.innerHTML = '';
    this.#previousFocus?.focus?.();
    this.#onClose?.();
  }

  #release() {
    this.#controller?.abort();
    this.#controller = null;
    for (const fn of this.#cleanups.splice(0)) {
      try { fn(); } catch (error) { console.error('[drawer] cleanup failed', error); }
    }
  }
}
