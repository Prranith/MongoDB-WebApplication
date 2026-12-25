/** Pure meeting view models (no DOM): list filters and event-log text. */

/** Meeting list filters. */
export const MEETING_STATUSES = [['open', 'Open (people in the room)'], ['closed', 'Closed (empty, not yet expired)'],
  ['', 'All rooms']];

/** A one-line description of a meeting event's payload. */
export function eventText(event) {
  const p = event?.payload ?? {};
  if (event?.kind === 'chat') return `${p.to ? `to ${p.to}: ` : ''}${p.text ?? ''}`;
  if (event?.kind === 'reaction') return String(p.emoji ?? '');
  if (event?.kind === 'participant') return String(p.action ?? '');
  const text = JSON.stringify(p);
  return text === '{}' ? '' : text.slice(0, 300);
}
