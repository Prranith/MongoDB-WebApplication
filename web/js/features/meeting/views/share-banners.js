/**
 * The editor-share banners above the stage: "You're sharing your editor" with
 * a stop button, and "<name> is sharing their editor" with a follow button
 * after you stopped following. Their buttons carry data-action attributes the
 * stage's delegated click handlers already listen for.
 *
 * A single-purpose view component extracted from StageView (SRP). It rewrites
 * its markup only when the banners actually change.
 */
import { html } from '../../../core/dom.js';

/**
 * @param {{editorSharing: boolean, sharedFile: string, followSharer: string, followMuted: boolean, sharerName: string}} model
 * @returns {string} the banners markup ('' when there is nothing to show)
 */
export function bannersMarkup({ editorSharing, sharedFile, followSharer, followMuted, sharerName }) {
  const banners = [];
  if (editorSharing) {
    banners.push(html`<div class="meeting-banner is-sharing"><span class="meeting-banner-dot"></span>
        <span>You're sharing your editor${sharedFile ? ` · ${sharedFile}` : ''}</span>
        <button type="button" class="btn btn-sm btn-secondary" data-action="stop-editor-share">Stop sharing</button></div>`);
  }
  if (followSharer && followMuted) {
    banners.push(html`<div class="meeting-banner"><span class="meeting-banner-dot"></span>
        <span>${sharerName} is sharing their editor</span>
        <button type="button" class="btn btn-sm btn-primary" data-action="follow">Follow</button></div>`);
  }
  return banners.join('');
}

export class ShareBanners {
  #container;
  #markup = '';

  /** @param {HTMLElement} container */
  constructor(container) {
    this.#container = container;
  }

  /** @param {Parameters<typeof bannersMarkup>[0]} model */
  render(model) {
    const markup = bannersMarkup(model);
    if (this.#markup === markup) return;
    this.#markup = markup;
    this.#container.innerHTML = markup;
  }
}
