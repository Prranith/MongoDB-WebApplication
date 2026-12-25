/** Pure request-telemetry view models (no DOM): window choices and failure tables. */
import { parseSubject } from '../format.js';

/**
 * Window choices (seconds) for server-side stats: request summaries and job
 * stats accept the same range, so every section shares this one list.
 */
export const STATS_WINDOWS = [['900', '15 min'], ['3600', '1 hour'], ['21600', '6 hours'], ['86400', '24 hours'],
  ['604800', '7 days']];

/** Hour choices for the failure tables (the server accepts exactly these). */
export const FAILURE_HOURS = [['1', '1 hour'], ['6', '6 hours'], ['24', '24 hours'], ['72', '3 days'], ['168', '7 days']];

/**
 * Rows for the "failed requests by user" table.
 * @param {{byCaller?: object[]}} report from GET /requests/failures
 * @returns {{subject: string, userId: string|null, label: string, sub: string, count: number,
 *            serverErrors: number, clientErrors: number, last: string, lastError: string}[]}
 */
export function failureCallers(report) {
  return (report?.byCaller ?? []).map((row) => {
    const { kind, id } = parseSubject(row.subject);
    const userId = row.userId ?? (kind === 'user' ? id : null);
    const label = row.user?.name || row.user?.email || (kind === 'ip' ? `anonymous \u00b7 ${id}` : row.subject || 'anonymous');
    return {
      subject: row.subject ?? '', userId, label, sub: row.user?.email && row.user?.name ? row.user.email : '',
      count: row.count ?? 0, serverErrors: row.serverErrors ?? 0, clientErrors: row.clientErrors ?? 0,
      last: row.last ?? '', lastError: row.lastError ?? '',
    };
  });
}
