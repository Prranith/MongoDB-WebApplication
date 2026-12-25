/**
 * Invite links (/j/<roomId>): where a room number leads. Pure.
 */
import { formatRoomId, isValidRoomId, normalizeRoomId } from '../../../contracts/room-ids.js';

/** Page that serves each room kind. */
const KIND_PATHS = Object.freeze({ exam: '/exams', meeting: '/meetings' });

/**
 * Parse the id from the URL.
 * @param {string} raw path segment, possibly spaced ("123 4567 8901") or legacy ("mtg-ab12")
 * @returns {{roomId: string, display: string, valid: boolean}}
 */
export function parseInvite(raw) {
  const roomId = normalizeRoomId(raw);
  return { roomId, display: formatRoomId(roomId), valid: isValidRoomId(roomId) };
}

/**
 * The page an invite opens, from the registry lookup.
 * @param {{roomId: string, kind: 'exam'|'meeting'|null}|null} lookup
 * @returns {string|null} null when no live room owns the number
 */
export function inviteTarget(lookup) {
  const base = lookup ? KIND_PATHS[lookup.kind] : undefined;
  return base && lookup.roomId ? `${base}/${encodeURIComponent(lookup.roomId)}` : null;
}

/**
 * Which page to show for a failed lookup.
 * @param {{status?: number, code?: string}} error
 * @returns {'invalid'|'offline'|'error'}
 */
export function failureKind(error) {
  if (error?.status === 422 || error?.status === 404) return 'invalid';
  if (error?.status === 0) return 'offline';
  return 'error';
}
