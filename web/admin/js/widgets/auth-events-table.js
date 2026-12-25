/** Sign-in and account events table (identity service), shared by the user drawer and the Audit log. */
import { dash, when } from '../format.js';
import { h, openLink, pill, table } from '../ui.js';

/** Sign-in and account events. */
export function authEventsTable(rows, { showUser = false } = {}) {
  return table([
    { h: 'When', f: (e) => when(e.createdAt) },
    { h: 'Event', f: (e) => e.kind },
    { h: 'Result', f: (e) => (e.success ? pill('success', 'good') : pill('failed', 'bad')) },
    ...(showUser ? [{ h: 'User', f: (e) => openLink('user', e.userId) }] : []),
    { h: 'Reason', f: (e) => dash(e.reason) },
    { h: 'IP', f: (e) => h`<span class="mono">${dash(e.ip)}</span>` },
    { h: 'Device', wrap: true, f: (e) => h`<span class="muted small">${dash(e.userAgent)}</span>` },
  ], rows ?? [], { empty: 'No events.' });
}
