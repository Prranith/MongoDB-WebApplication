/** Audit log: every administrator action (and denial), plus recent sign-in events. */
import { on } from '../../../js/core/dom.js';
import { ago, humanize, num, when } from '../format.js';
import { RECORD_KIND_SET } from '../routes.js';
import { h, mount, options, pill, slot, table } from '../ui.js';
import { authEventsTable } from '../widgets/auth-events-table.js';

const LIMITS = [['100', 'Last 100'], ['200', 'Last 200'], ['500', 'Last 500']];
const OUTCOMES = [['', 'All outcomes'], ['success', 'Success'], ['failed', 'Failed'], ['denied', 'Denied']];
const filters = { limit: '200', outcome: '', text: '' };

export default {
  id: 'audit',
  title: 'Audit log',
  live: false,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    let data = null;
    const paint = () => paintTables(host, data);

    ctx.onCleanup(on(host, 'change', '[data-filter=limit]', (event, select) => {
      filters.limit = select.value;
      ctx.refresh();
    }));
    ctx.onCleanup(on(host, 'change', '[data-filter=outcome]', (event, select) => {
      filters.outcome = select.value;
      paint();
    }));
    ctx.onCleanup(on(host, 'input', '[data-filter=text]', (event, input) => {
      filters.text = input.value.trim().toLowerCase();
      paint();
    }));

    return {
      async refresh({ first }) {
        data = await api.audit({ limit: Number(filters.limit) }, { signal });
        if (first || !host.querySelector('#a-admin')) {
          mount(host, h`
            <div class="toolbar">
              <select class="select auto" data-filter="limit" aria-label="Entries">${options(LIMITS, filters.limit)}</select>
              <select class="select auto" data-filter="outcome" aria-label="Outcome">${options(OUTCOMES, filters.outcome)}</select>
              <input class="input grow" type="search" data-filter="text" value="${filters.text}" placeholder="Filter by admin, action or target" aria-label="Filter"/>
            </div>
            <div class="card"><h3>Administrator actions <span class="muted" id="a-count"></span></h3><div id="a-admin"></div></div>
            <div class="card"><h3>Sign-in and account events</h3><div id="a-auth"></div></div>`);
        }
        paint();
      },
    };
  },
};

function paintTables(host, data) {
  const rows = (data?.admin ?? []).filter((e) => (!filters.outcome || e.outcome === filters.outcome)
    && (!filters.text || `${e.adminEmail} ${e.action} ${e.target}`.toLowerCase().includes(filters.text)));
  slot(host, 'a-count', `(${num(rows.length)} of ${num(data?.admin?.length ?? 0)})`);
  slot(host, 'a-admin', table([
    { h: 'When', f: (e) => h`<span title="${when(e.createdAt)}">${ago(e.createdAt)}</span>` },
    { h: 'Admin', f: (e) => h`${e.adminEmail}<div class="muted small">${humanize(e.role)}</div>` },
    { h: 'Action', f: (e) => h`<span class="mono">${e.action}</span>` },
    { h: 'Target', f: (e) => targetCell(e) },
    { h: 'Outcome', f: (e) => pill(e.outcome, e.outcome === 'success' ? 'good' : e.outcome === 'denied' ? 'warn' : 'bad') },
    { h: 'Details', wrap: true, f: (e) => (Object.keys(e.metadata ?? {}).length
      ? h`<span class="mono small">${JSON.stringify(e.metadata)}</span>` : '') },
    { h: 'Correlation', f: (e) => h`<span class="mono muted small">${e.correlationId || '\u2014'}</span>` },
  ], rows, { empty: 'No administrator actions match.' }));
  slot(host, 'a-auth', data?.auth === null || data?.auth === undefined
    ? h`<div class="muted">The identity service is not enabled.</div>`
    : authEventsTable(data.auth, { showUser: true }));
}

/** Targets of actions on an openable record kind (user, exam, meeting, job) open their record. */
function targetCell(entry) {
  const kind = String(entry.action).split('.')[0];
  if (RECORD_KIND_SET.has(kind) && entry.target) {
    return h`<a href="#" class="link mono" data-open="${kind}:${entry.target}">${entry.target}</a>`;
  }
  return h`<span class="mono">${entry.target}</span>`;
}
