/**
 * The paged "Others" viewer for large meetings: the people that do not fit
 * the gallery, 16 per page.
 */
import { html, raw } from '../../../core/dom.js';
import { othersPage } from '../model/layout.js';
import { ICONS } from './icons.js';

export class OthersOverlay {
  #root;
  #grid;
  #page = 0;
  open = false;

  /** @param {HTMLElement} host the video area */
  constructor(host) {
    this.#root = document.createElement('div');
    this.#root.className = 'meeting-others';
    this.#root.hidden = true;
    this.#root.innerHTML = html`
      <div class="meeting-others-head">
        <span class="meeting-others-title">Others</span>
        <div class="meeting-others-nav">
          <button type="button" class="meeting-icon-btn" data-action="others-prev" title="Previous page">${raw(ICONS.prev)}</button>
          <span class="meeting-others-page">1 / 1</span>
          <button type="button" class="meeting-icon-btn" data-action="others-next" title="Next page">${raw(ICONS.next)}</button>
        </div>
        <button type="button" class="meeting-icon-btn" data-action="others-close" title="Close">${raw(ICONS.close)}</button>
      </div>
      <div class="meeting-others-grid"></div>`;
    this.#grid = this.#root.querySelector('.meeting-others-grid');
    host.appendChild(this.#root);
  }

  show() {
    this.open = true;
    this.#page = 0;
    this.#root.hidden = false;
  }

  hide() {
    this.open = false;
    this.#root.hidden = true;
    this.#grid.replaceChildren();
  }

  turn(step) {
    this.#page += step;
  }

  /**
   * @param {string[]} ids    the overflow tile ids
   * @param {(id: string) => HTMLElement} tileOf
   */
  render(ids, tileOf) {
    if (!this.open) return;
    if (!ids.length) { this.hide(); return; }
    const { ids: shown, page, pages } = othersPage(ids, this.#page);
    this.#page = page;
    this.#root.querySelector('.meeting-others-title').textContent = `Others (${ids.length})`;
    this.#root.querySelector('.meeting-others-page').textContent = `${page + 1} / ${pages}`;
    this.#root.querySelectorAll('[data-action="others-prev"], [data-action="others-next"]').forEach((b) => { b.disabled = pages <= 1; });
    const tiles = shown.map(tileOf);
    if (tiles.some((tile, i) => this.#grid.children[i] !== tile) || this.#grid.children.length !== tiles.length) {
      this.#grid.replaceChildren(...tiles);
    }
  }

  destroy() {
    this.#root.remove();
  }
}
