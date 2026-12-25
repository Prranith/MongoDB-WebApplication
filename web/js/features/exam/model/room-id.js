/**
 * Room number input formatting. Parsing, validation, display and invite links
 * come from the shared helpers in contracts/room-ids.js.
 */

/** Formats a partly typed number as the user types ("1234" -> "123 4"). */
export function formatTypedRoomId(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '').slice(0, 11);
  return [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7)].filter(Boolean).join(' ');
}
