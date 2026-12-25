/**
 * Drag the picture-in-picture slot (your own video while someone presents)
 * anywhere inside the video area. The position survives re-renders and is
 * reset when the layout no longer uses a picture-in-picture.
 */
import { clampPosition } from '../model/layout.js';

const DRAG_THRESHOLD = 4;

export class PipDrag {
  #area;
  #slot;
  #position = null;
  #drag = null;
  #moved = false;
  #offs = [];

  /**
   * @param {HTMLElement} area the video area (positioning context)
   * @param {HTMLElement} slot the PiP container
   */
  constructor(area, slot) {
    this.#area = area;
    this.#slot = slot;
    const listen = (type, handler) => {
      slot.addEventListener(type, handler);
      this.#offs.push(() => slot.removeEventListener(type, handler));
    };
    listen('pointerdown', (event) => this.#start(event));
    listen('pointermove', (event) => this.#move(event));
    listen('pointerup', () => this.#end());
    listen('pointercancel', () => this.#end());
    // A click right after a drag is not a click.
    listen('click', (event) => { if (this.#moved) { event.stopPropagation(); event.preventDefault(); this.#moved = false; } });
    listen('dblclick', (event) => { if (this.#moved) event.stopPropagation(); });
  }

  /** Re-apply the remembered position (or the default corner). */
  apply() {
    const style = this.#slot.style;
    if (!this.#position) {
      Object.assign(style, { left: '', top: '', right: '', bottom: '' });
      return;
    }
    const position = clampPosition(this.#position, this.#size(), this.#areaSize());
    Object.assign(style, { left: `${position.left}px`, top: `${position.top}px`, right: 'auto', bottom: 'auto' });
  }

  reset() {
    this.#position = null;
    this.apply();
  }

  destroy() {
    this.#offs.forEach((off) => off());
    this.#offs = [];
  }

  #start(event) {
    if (event.button !== 0 || event.target.closest('button')) return;
    const area = this.#area.getBoundingClientRect();
    const slot = this.#slot.getBoundingClientRect();
    this.#drag = { x: event.clientX, y: event.clientY, left: slot.left - area.left, top: slot.top - area.top, id: event.pointerId };
    this.#moved = false;
    this.#slot.classList.add('is-dragging');
    try { this.#slot.setPointerCapture(event.pointerId); } catch { /* ignore */ }
  }

  #move(event) {
    if (!this.#drag || event.pointerId !== this.#drag.id) return;
    const dx = event.clientX - this.#drag.x;
    const dy = event.clientY - this.#drag.y;
    if (Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD) this.#moved = true;
    if (!this.#moved) return;
    this.#position = { left: this.#drag.left + dx, top: this.#drag.top + dy };
    this.apply();
  }

  #end() {
    if (!this.#drag) return;
    this.#drag = null;
    this.#slot.classList.remove('is-dragging');
  }

  #size() {
    return { width: this.#slot.offsetWidth, height: this.#slot.offsetHeight };
  }

  #areaSize() {
    return { width: this.#area.clientWidth, height: this.#area.clientHeight };
  }
}
