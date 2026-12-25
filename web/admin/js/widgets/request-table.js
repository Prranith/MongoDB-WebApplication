/**
 * Request-log widgets shared by the Requests section, the user drawer and the
 * Rate limits section (pure markup, no state).
 */
import { ago, dash, httpTone, ms, when } from '../format.js';
import { h, openLink, pill, table } from '../ui.js';

/** Request-log rows. */
export function requestTable(rows, { showSubject = true } = {}) {
  return table([
    { h: 'When', f: (r) => h`<span title="${when(r.at)}">${ago(r.at)}</span>` },
    { h: 'Status', f: (r) => pill(r.status, httpTone(r.status)) },
    { h: 'Request', wrap: true, f: (r) => h`<span class="mono">${r.method} ${r.path}</span>` },
    { h: 'Time', num: true, f: (r) => ms(r.ms) },
    ...(showSubject ? [{ h: 'Caller', f: (r) => subjectCell(r.subject) }] : []),
    { h: 'Error', wrap: true, f: (r) => (r.error ? h`<span class="text-bad small">${r.error}</span>` : '') },
    { h: 'Route', wrap: true, f: (r) => h`<span class="mono muted small">${dash(r.route)}</span>` },
    { h: 'Correlation', f: (r) => h`<span class="mono muted small">${dash(r.cid)}</span>` },
  ], rows, { empty: 'No requests.' });
}

/** A telemetry subject: users open their record, IPs are shown as text. */
export function subjectCell(subject) {
  const text = String(subject ?? '');
  if (text.startsWith('user:')) return openLink('user', text.slice(5), text);
  return h`<span class="mono muted">${dash(text)}</span>`;
}
