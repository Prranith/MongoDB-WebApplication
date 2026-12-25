/**
 * Room numbers: pure value-object rules shared by every feature and client.
 *
 * Pattern: Value Object (normalise, validate, format) kept in the contracts
 * layer, so domain models and views do not depend on the HTTP transport.
 *
 * Room numbers are 11 digits with no leading zero, shown as "123 4567 8901".
 * Legacy ids (MNG-XXX for exams, MTG-XXXX for meetings) are still accepted.
 * The helpers mirror codeleaf/contracts/room_ids.py exactly.
 */

const MODERN = /^[1-9][0-9]{10}$/;
const LEGACY = /^(MNG-[A-Z0-9]{3,12}|MTG-[A-Z0-9]{4,16})$/;
const SEPARATORS = /[\s\-.]/g;

/**
 * Canonical form of a typed or pasted room number: upper-cased, without a
 * "ROOM:" prefix, spaces, dashes or dots (legacy ids keep their dash).
 * @param {string|null|undefined} raw
 * @returns {string}
 */
export function normalizeRoomId(raw) {
  let value = String(raw ?? '').trim().toUpperCase();
  if (value.startsWith('ROOM:')) value = value.slice(5);
  if (LEGACY.test(value)) return value;
  return value.replace(SEPARATORS, '');
}

/** @param {string} raw @returns {boolean} true for a modern or legacy room number. */
export function isValidRoomId(raw) {
  const id = normalizeRoomId(raw);
  return MODERN.test(id) || LEGACY.test(id);
}

/** "12345678901" -> "123 4567 8901"; other formats are returned normalised. */
export function formatRoomId(raw) {
  const id = normalizeRoomId(raw);
  return MODERN.test(id) ? `${id.slice(0, 3)} ${id.slice(3, 7)} ${id.slice(7)}` : id;
}

/** Shareable invite link: `${origin}/j/<id>`. */
export function inviteUrl(raw, origin = globalThis.location?.origin ?? '') {
  return `${origin}/j/${encodeURIComponent(normalizeRoomId(raw))}`;
}
