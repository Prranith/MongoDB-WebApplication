/** The round account avatar used in the header (photo, or a silhouette). */
import { html, raw } from '../../../core/dom.js';

const SILHOUETTE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 12a4.2 4.2 0 1 0 0-8.4A4.2 4.2 0 0 0 12 12Zm0 2.1c-4.05 0-7.35 2.1-7.35 4.7 0 .66.54 1.2 1.2 1.2h12.3c.66 0 1.2-.54 1.2-1.2 0-2.6-3.3-4.7-7.35-4.7Z"/></svg>';

/**
 * Markup for an avatar. Only data:image and http(s) sources are used.
 * @param {{avatar?: string}|null} user
 */
export function avatarMarkup(user) {
  const src = String(user?.avatar || '');
  const usable = /^(data:image\/|https?:\/\/)/i.test(src);
  return usable
    ? html`<span class="shell-avatar"><img src="${src}" alt="" data-avatar-img/></span>`
    : html`<span class="shell-avatar">${raw(SILHOUETTE_SVG)}</span>`;
}

/** Swap broken avatar images for the silhouette (call after rendering). */
export function guardAvatarImages(root) {
  for (const img of root.querySelectorAll('img[data-avatar-img]')) {
    img.addEventListener('error', () => { img.parentElement.innerHTML = SILHOUETTE_SVG; }, { once: true });
  }
}
