/**
 * Floating launchers for docked tools that ask for one (`launcher: true`,
 * e.g. CodeLeaf AI): a round button in the corner of the IDE that opens the
 * tool. It can be dragged anywhere; the position is remembered per tool.
 * Hidden while its tool is open.
 */
import { legacyStorage, LocalStore } from '../../../core/storage.js';

const MARGIN = 8;
const DRAG_THRESHOLD = 4;
/** Where the old app remembered the AI launcher. */
const LEGACY_POSITION = { assistant: 'codeleaf-ai-launcher-position' };

export class ToolLauncher {
  #host;
  #onOpen;
  #store;
  #buttons = new Map();
  #onResize = () => this.#buttons.forEach((button) => this.#clamp(button));

  /**
   * @param {HTMLElement} host       the IDE root (buttons are position: fixed)
   * @param {{onOpen: (id: string) => void, store?: LocalStore}} deps
   */
  constructor(host, { onOpen, store = new LocalStore('workspace') }) {
    this.#host = host;
    this.#onOpen = onOpen;
    this.#store = store;
    window.addEventListener('resize', this.#onResize);
  }

  /** Show a launcher for every tool that wants one, except the open tool. */
  render(tools, openId) {
    const wanted = new Map(tools.filter((tool) => tool.launcher).map((tool) => [tool.id, tool]));
    for (const [id, button] of this.#buttons) {
      if (!wanted.has(id)) { button.remove(); this.#buttons.delete(id); }
    }
    for (const [id, tool] of wanted) {
      const button = this.#buttons.get(id) ?? this.#create(tool);
      button.hidden = id === openId;
      button.setAttribute('aria-expanded', String(id === openId));
    }
  }

  destroy() {
    window.removeEventListener('resize', this.#onResize);
    this.#buttons.forEach((button) => button.remove());
    this.#buttons.clear();
  }

  #create(tool) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ws-launcher';
    button.dataset.launcher = tool.id;
    button.title = `Open ${tool.label} (drag to move)`;
    button.setAttribute('aria-label', `Open ${tool.label}`);
    const image = document.createElement('img');
    image.alt = '';
    image.src = tool.icon || '/assets/branding/codeleaf-emblem.png';
    button.appendChild(image);
    this.#host.appendChild(button);
    this.#buttons.set(tool.id, button);
    this.#restore(tool.id, button);
    this.#bindDrag(tool.id, button);
    return button;
  }

  #restore(id, button) {
    let saved = this.#store.get(`launcher:${id}`, null);
    if (!saved && LEGACY_POSITION[id]) {
      saved = legacyStorage.json(LEGACY_POSITION[id]);
    }
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
      this.#place(button, saved.left, saved.top);
      requestAnimationFrame(() => this.#clamp(button));
    }
  }

  #bindDrag(id, button) {
    let drag = null;
    let moved = false;
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const rect = button.getBoundingClientRect();
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
      moved = false;
      button.setPointerCapture?.(event.pointerId);
    });
    button.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) <= DRAG_THRESHOLD) return;
      moved = true;
      button.classList.add('is-dragging');
      this.#place(button, drag.left + dx, drag.top + dy);
      this.#clamp(button);
    });
    const end = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag = null;
      button.classList.remove('is-dragging');
      if (moved) this.#store.set(`launcher:${id}`, { left: button.offsetLeft, top: button.offsetTop });
    };
    button.addEventListener('pointerup', end);
    button.addEventListener('pointercancel', end);
    button.addEventListener('click', (event) => {
      if (moved) { event.preventDefault(); moved = false; return; }
      this.#onOpen(id);
    });
  }

  #place(button, left, top) {
    Object.assign(button.style, { left: `${left}px`, top: `${top}px`, right: 'auto', bottom: 'auto' });
  }

  /** Keep the button inside the window (after a drag or a resize). */
  #clamp(button) {
    if (!button.style.left) return;
    const maxLeft = Math.max(MARGIN, window.innerWidth - button.offsetWidth - MARGIN);
    const maxTop = Math.max(MARGIN, window.innerHeight - button.offsetHeight - MARGIN);
    this.#place(button, Math.min(maxLeft, Math.max(MARGIN, button.offsetLeft)), Math.min(maxTop, Math.max(MARGIN, button.offsetTop)));
  }
}
