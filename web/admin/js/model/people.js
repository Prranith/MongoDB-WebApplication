/** Pure user view models (no DOM): avatars, sign-in providers, presence and last activity. */
import { DASH, toDate } from '../format.js';

/** Initials for an avatar placeholder: "Ada Lovelace" -> "AL", "bob@x.io" -> "B". */
export function initials(name, email = '') {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length) return words.slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  return String(email || '?').trim().charAt(0).toUpperCase() || '?';
}

/** Only data: image URLs (what identity stores) may be used as an avatar source. */
export const safeAvatar = (value) => (/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(String(value ?? '')) ? value : '');

/** "Password", "Google + password"... from provider ids. */
export function providerLabel(providers) {
  const names = { password: 'Password', google: 'Google', github: 'GitHub', microsoft: 'Microsoft' };
  const list = (providers ?? []).map((p) => names[p] ?? p);
  return list.length ? list.join(' + ') : DASH;
}

/**
 * Presence of a user-list row.
 * @returns {{online: boolean, label: string, tone: string}}
 */
export function presence(user) {
  if (user?.status === 'suspended') return { online: false, label: 'suspended', tone: 'warn' };
  return user?.online ? { online: true, label: 'online', tone: 'good' } : { online: false, label: 'offline', tone: '' };
}

/** The later of a user row's newest session activity and newest request, or null. */
export function lastActivity(user) {
  const times = [user?.lastSeenAt, user?.lastRequestAt].map(toDate).filter(Boolean);
  return times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null;
}
