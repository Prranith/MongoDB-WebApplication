/**
 * Floating emoji bursts for reactions: each lives for a short while, and only
 * the latest few are kept on screen.
 *
 * A single-purpose view component extracted from StageView (SRP); StageView
 * composes it and feeds it the call's "reaction" events.
 */
import { html } from '../../../core/dom.js';

export const BURST_MS = 2400;
export const MAX_BURSTS = 8;

export class ReactionBursts {
  #container;
  #timers = new Set();

  /** @param {HTMLElement} container the (aria-hidden) reactions layer */
  constructor(container) {
    this.#container = container;
  }

  /** @param {{emoji: string, name: string}} reaction */
  show({ emoji, name }) {
    const container = this.#container;
    const burst = document.createElement('span');
    burst.className = 'meeting-burst';
    burst.innerHTML = html`<span class="meeting-burst-emoji">${emoji}</span><span class="meeting-burst-name">${name}</span>`;
    burst.style.setProperty('--meeting-burst-shift', `${Math.round(Math.random() * 24 - 12)}px`);
    container.appendChild(burst);
    while (container.children.length > MAX_BURSTS) container.firstElementChild.remove();
    const timer = setTimeout(() => { burst.remove(); this.#timers.delete(timer); }, BURST_MS);
    this.#timers.add(timer);
  }

  destroy() {
    this.#timers.forEach(clearTimeout);
    this.#timers.clear();
  }
}
