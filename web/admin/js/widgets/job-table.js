/** Job list widgets shared by the Jobs section, the exam and user drawers and the job drawer. */
import { ago, ms, num, shortId } from '../format.js';
import { h, openLink, pill, table } from '../ui.js';

/** The job list table. */
export function jobsTable(rows) {
  return table([
    { h: 'Job', f: (j) => h`<span class="mono">${shortId(j.id, 14)}</span>` },
    { h: 'Kind', f: (j) => j.kind },
    { h: 'State', f: (j) => pill(j.state) },
    { h: 'Owner', f: (j) => ownerCell(j.owner) },
    { h: 'Language', f: (j) => j.meta?.language ?? '\u2014' },
    { h: 'Room', f: (j) => (j.meta?.roomId ? openLink('exam', j.meta.roomId) : '\u2014') },
    { h: 'Wait', num: true, f: (j) => ms(j.waitMs) },
    { h: 'Run', num: true, f: (j) => ms(j.runMs) },
    { h: 'Tries', num: true, f: (j) => num(j.attempts) },
    { h: 'Created', f: (j) => ago(j.createdAt) },
    { h: 'Error', wrap: true, f: (j) => h`<span class="text-bad small">${j.error?.message ?? j.lastError ?? ''}</span>` },
  ], rows, { empty: 'No jobs.', rowAttrs: (j) => ({ open: `job:${j.id}` }) });
}

/** A job owner ("user:<id>") as a link to the user. */
export function ownerCell(owner) {
  const text = String(owner ?? '');
  return text.startsWith('user:') ? openLink('user', text.slice(5), shortId(text, 18))
    : h`<span class="mono small">${text || '\u2014'}</span>`;
}
