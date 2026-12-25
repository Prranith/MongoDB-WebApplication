/**
 * Drag (pointer) and keyboard resizing of the paper's question/answer split.
 * The ratio is remembered in this browser for every exam.
 */
import { LocalStore } from '../../../../core/storage.js';
import { DEFAULT_RATIO, clampRatio, keyRatio, ratioAt, splitStyle } from '../../model/split.js';

const KEY = 'paper-split';
const HANDLE = '[data-exam-split]';

/** The separator's pointer and keyboard handlers, held by one pane. */
class SplitPane {
  #host;
  #store;
  #ratio;
  #drag = null;
  #listeners;

  constructor(host, store) {
    this.#host = host;
    this.#store = store;
    this.#ratio = clampRatio(store.get(KEY, DEFAULT_RATIO));
    this.#listeners = [['pointerdown', (e) => this.#onPointerDown(e)], ['pointermove', (e) => this.#onPointerMove(e)],
      ['pointerup', (e) => this.#onPointerUp(e)], ['pointercancel', (e) => this.#onPointerUp(e)],
      ['keydown', (e) => this.#onKeyDown(e)], ['dblclick', (e) => this.#onDoubleClick(e)]];
    for (const [type, handler] of this.#listeners) host.addEventListener(type, handler);
  }

  /** Apply the ratio to the current layout (call after each re-render). */
  apply() {
    const box = this.#layout();
    if (!box) return;
    const style = splitStyle(this.#ratio);
    box.style.setProperty('--exam-q-fr', style.question);
    box.style.setProperty('--exam-a-fr', style.answer);
    const handle = box.querySelector(HANDLE);
    handle?.setAttribute('aria-valuenow', String(style.percent));
    handle?.setAttribute('aria-valuetext', `Question pane ${style.percent}%`);
  }

  dispose() {
    for (const [type, handler] of this.#listeners) this.#host.removeEventListener(type, handler);
    document.body.classList.remove('exam-split-dragging');
  }

  #layout() { return this.#host.querySelector('.exam-q-layout.is-split'); }

  #set(next, { save = true } = {}) {
    this.#ratio = clampRatio(next);
    this.apply();
    if (save) this.#store.set(KEY, this.#ratio);
  }

  #onPointerDown(event) {
    const handle = event.target.closest?.(HANDLE);
    if (!handle || event.button !== 0) return;
    event.preventDefault();
    this.#drag = { handle, pointerId: event.pointerId };
    handle.setPointerCapture?.(event.pointerId);
    handle.classList.add('is-dragging');
    document.body.classList.add('exam-split-dragging');
  }

  #onPointerMove(event) {
    if (!this.#drag || event.pointerId !== this.#drag.pointerId) return;
    const box = this.#layout();
    if (box) this.#set(ratioAt(event.clientX, box.getBoundingClientRect()), { save: false });
  }

  #onPointerUp(event) {
    const drag = this.#drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.handle.releasePointerCapture?.(event.pointerId);
    drag.handle.classList.remove('is-dragging');
    document.body.classList.remove('exam-split-dragging');
    this.#drag = null;
    this.#store.set(KEY, this.#ratio);
  }

  #onKeyDown(event) {
    if (!event.target.closest?.(HANDLE)) return;
    const next = keyRatio(this.#ratio, event.key);
    if (next === null) return;
    event.preventDefault();
    this.#set(next);
  }

  #onDoubleClick(event) {
    if (event.target.closest?.(HANDLE)) this.#set(DEFAULT_RATIO);
  }
}

/**
 * @param {HTMLElement} host  the paper; the layout (.exam-q-layout.is-split) is re-rendered per question
 * @param {{store?: {get, set}}} [options]
 * @returns {{apply: () => void, dispose: () => void}}
 */
export function bindSplit(host, { store = new LocalStore('exam') } = {}) {
  return new SplitPane(host, store);
}
