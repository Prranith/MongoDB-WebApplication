/** Small person markup shared by the users list and the user drawer. */
import { dash } from '../format.js';
import { initials, presence, safeAvatar } from '../model/people.js';
import { h } from '../ui.js';

/** The stored picture (data: images only) or an initials badge. */
export function avatar(user, { large = false } = {}) {
  const cls = large ? 'avatar avatar-lg' : 'avatar';
  const src = safeAvatar(user?.avatar);
  if (src) return h`<img class="${cls}" src="${src}" alt="" loading="lazy"/>`;
  return h`<span class="${cls}" aria-hidden="true">${initials(user?.name, user?.email)}</span>`;
}

/** Avatar, name and e-mail in one cell. */
export const personCell = (user) => h`<span class="person">${avatar(user)}
  <span class="person-text"><b>${dash(user?.name)}</b><span class="muted small">${dash(user?.email)}</span></span></span>`;

/** A presence dot with its word. */
export function presenceCell(user) {
  const p = presence(user);
  return h`<span class="presence ${p.tone ? `presence-${p.tone}` : ''}"></span>${p.label}`;
}
