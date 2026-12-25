/**
 * Meeting numbers on the client. The shared helpers come from
 * contracts/room-ids.js (they mirror codeleaf.contracts.room_ids); this module adds
 * the meeting forms' typing format and paste handling. Pure functions.
 */
import { normalizeRoomId } from '../../../contracts/room-ids.js';

export { normalizeRoomId, isValidRoomId, formatRoomId as displayRoomId, inviteUrl } from '../../../contracts/room-ids.js';

/**
 * Format what the user is typing into "123 4567 8901" (digits only, max 11).
 * Text that looks like a legacy id is upper-cased and left alone.
 * @param {string} raw
 */
export function formatRoomIdInput(raw) {
  const text = String(raw ?? '');
  if (/[A-Za-z]/.test(text)) return text.toUpperCase().slice(0, 20);
  const digits = text.replace(/\D/g, '').slice(0, 11);
  return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7)].filter(Boolean).join(' ');
}

/**
 * Read a meeting id from what someone typed or pasted: "123 4567 8901",
 * "12345678901" or an invite link ".../j/12345678901".
 * @param {string} text
 * @returns {string} canonical id ('' when empty)
 */
export function roomIdFromText(text) {
  const link = String(text ?? '').match(/\/(?:j|meetings)\/([^/?#\s]+)/);
  let value = link ? link[1] : String(text ?? '');
  try { value = decodeURIComponent(value); } catch { /* keep as typed */ }
  return normalizeRoomId(value);
}
