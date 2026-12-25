/**
 * "Your exams" on the portal: the signed-in mentor's exams from the server
 * (GET /api/v1/exams?mine=true), with the rooms this browser remembers as the
 * offline fallback. DOM-free.
 */

/** Filter buttons: [status query, label]. */
export const MINE_FILTERS = [['', 'All'], ['waiting', 'Waiting'], ['live', 'Live'], ['ended', 'Ended']];

/** Errors that mean "the server could not be reached", not "you may not". */
export function isOffline(error) {
  return !error?.status || error.status >= 500 || error.name === 'TypeError';
}

/**
 * The second line of an entry.
 * @param {object} item  list item {status, scheduledStartAt, scheduleConfirmed, startedAt, endedAt, createdAt, participantCount, questionCount}
 * @param {{formatWhen: (iso: string) => string, timeAgo: (iso: string) => string}} format
 */
export function mineDetail(item, { formatWhen, timeAgo }) {
  const parts = [];
  if (item.status === 'live') parts.push(`Started ${timeAgo(item.startedAt)}`);
  else if (item.status === 'ended') parts.push(`Ended ${timeAgo(item.endedAt)}`);
  else if (item.scheduledStartAt) parts.push(`${item.scheduleConfirmed ? 'Starts' : 'Planned for'} ${formatWhen(item.scheduledStartAt)}`);
  else if (item.createdAt) parts.push(`Created ${timeAgo(item.createdAt)}`);
  const questions = Number(item.questionCount ?? 0);
  parts.push(`${questions} question${questions === 1 ? '' : 's'}`);
  if (item.status !== 'waiting' || item.participantCount) parts.push(`${item.participantCount ?? 0} joined`);
  return parts.filter(Boolean).join(' · ');
}

/**
 * Offline fallback: the mentor rooms remembered on this device, matching the filter when the status is known.
 * @param {{roomId, role, title, savedAt}[]} recent
 */
export function rememberedMine(recent) {
  return (recent ?? []).filter((r) => r.role === 'mentor')
    .map((r) => ({ roomId: r.roomId, title: r.title, status: null, savedAt: r.savedAt, remembered: true }));
}

/** Recent rooms not already shown under "Your exams". */
export function notListed(recent, items) {
  const listed = new Set((items ?? []).map((item) => item.roomId));
  return (recent ?? []).filter((r) => !listed.has(r.roomId));
}

/** Append a page, dropping rooms already shown (a new exam may shift the pages). */
export function appendPage(items, page) {
  const seen = new Set(items.map((item) => item.roomId));
  return [...items, ...(page ?? []).filter((item) => !seen.has(item.roomId))];
}
