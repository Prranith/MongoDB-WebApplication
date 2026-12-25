/** Small text helpers shared by the meeting views. Pure functions. */

/**
 * Up to two initials from the letters and digits of a name:
 * "Ada Lovelace" -> "AL", "grace" -> "G", "Host (You)" -> "HY", "" -> "?".
 * @param {string} name
 */
export function initials(name) {
  const letters = String(name ?? '').split(/[\s_-]+/)
    .map((part) => part.match(/[\p{L}\p{N}]/u)?.[0])
    .filter(Boolean);
  if (!letters.length) return '?';
  const picked = letters.length === 1 ? letters : [letters[0], letters[letters.length - 1]];
  return picked.join('').toUpperCase();
}

/**
 * Elapsed call time: "04:09", or "1:02:03" past an hour.
 * @param {number} ms
 */
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** @param {number} count */
export function participantCountLabel(count) {
  return count === 1 ? '1 participant' : `${count} participants`;
}

/**
 * Collapse whitespace and clamp, like the server does for display names.
 * @param {string} raw
 * @param {number} [max=60]
 */
export function cleanName(raw, max = 60) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}
