/** Jobs: queue load and throughput, and every job by state; a row opens the job. */
import { on } from '../../../js/core/dom.js';
import { quietly } from '../actions.js';
import { dur, fraction, ms, num, windowLabel } from '../format.js';
import { STATS_WINDOWS } from '../model/requests.js';
import { CursorList } from '../paging.js';
import { bindMoreButton } from '../paging-view.js';
import { bar, h, kpi, mount, moreButton, options, pill, slot, table } from '../ui.js';
import { jobsTable } from '../widgets/job-table.js';
import { drainButton, drainNow } from '../widgets/queue-drain.js';

const STATES = [['', 'All jobs'], ['queued', 'Waiting'], ['running', 'Running'], ['done', 'Done'],
  ['failed', 'Failed'], ['superseded', 'Superseded']];
const filters = { state: '', window: '3600' };

export default {
  id: 'jobs',
  title: 'Jobs',
  live: true,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    const list = new CursorList((cursor) => api.jobs({ state: filters.state, cursor, limit: 50 }, { signal }));
    const paintList = () => slot(host, 'j-list', h`${jobsTable(list.items)}${moreButton(list)}`);
    const loadStats = async () => paintStats(host, await api.jobStats({ window: Number(filters.window) }, { signal }));

    ctx.onCleanup(on(host, 'change', '[data-filter]', async (event, select) => {
      filters[select.dataset.filter] = select.value;
      if (select.dataset.filter === 'window') await quietly(loadStats());
      else if (await quietly(list.load({ reset: true }))) paintList();
    }));
    ctx.onCleanup(on(host, 'click', '[data-action=drain]', (event, button) => drainNow(api, button, () => ctx.refresh())));
    ctx.onCleanup(bindMoreButton(host, list, paintList));

    return {
      async refresh({ first, reset }) {
        if (first) mount(host, skeleton(ctx.admin.canOperate));
        const [, changed] = await Promise.all([loadStats(), list.load({ reset })]);
        if (changed) paintList();
      },
    };
  },
};

function skeleton(canOperate) {
  return h`
    <div class="toolbar">
      <label class="field-inline">Stats window <select class="select auto" data-filter="window">${options(STATS_WINDOWS, filters.window)}</select></label>
      <span class="grow"></span>${canOperate ? drainButton() : ''}<a href="/admin/queue" data-goto="queue">Queue settings</a>
    </div>
    <div id="j-kpis" class="grid kpis"></div>
    <div class="grid two">
      <div class="card"><h3>Waiting and running, by kind</h3><div id="j-kinds"></div></div>
      <div class="card"><h3>Finished in the window <span class="muted" id="j-window"></span></h3><div id="j-recent"></div></div>
    </div>
    <div class="toolbar">
      <select class="select auto" data-filter="state" aria-label="Job state">${options(STATES, filters.state)}</select>
    </div>
    <div id="j-list"></div>`;
}

function paintStats(host, s) {
  const busy = fraction(s.running, s.slots);
  const byState = s.byState ?? {};
  slot(host, 'j-kpis', [
    kpi('Slots busy', `${num(s.running)} / ${num(s.slots)}`, bar(busy, busy >= 1 ? 'warn' : ''), busy >= 1 ? 'warn' : ''),
    kpi('Waiting', num(s.queued), `oldest ${dur(s.oldestWaitingSeconds)}`, s.queued > 50 ? 'warn' : ''),
    kpi('Throughput', `${num(s.throughputPerMinute, 1)}/min`, `${num(s.finishedInWindow)} in ${windowLabel(s.windowSeconds)}`),
    kpi('Avg wait / run', ms(s.avgWaitMs), h`run ${ms(s.avgRunMs)}`),
    kpi('Failed in window', num(s.failures), '', s.failures ? 'bad' : ''),
    kpi('Stored', num((byState.done ?? 0) + (byState.failed ?? 0) + (byState.superseded ?? 0)),
      `${num(byState.done)} done \u00b7 ${num(byState.failed)} failed \u00b7 ${num(byState.superseded)} superseded`),
    kpi('Queue', s.enabled ? pill('enabled', 'good') : pill('disabled', 'warn'),
      `${num((s.kinds ?? []).length)} job kinds registered`),
  ]);
  slot(host, 'j-kinds', table([
    { h: 'Kind', f: ([kind]) => kind },
    { h: 'Running', num: true, f: ([, c]) => num(c.running ?? 0) },
    { h: 'Waiting', num: true, f: ([, c]) => num(c.queued ?? 0) },
  ], Object.entries(s.byKind ?? {}), { empty: 'The queue is idle.' }));
  slot(host, 'j-window', `(${windowLabel(s.windowSeconds)})`);
  slot(host, 'j-recent', table([
    { h: 'Kind', f: (r) => r.kind },
    { h: 'State', f: (r) => pill(r.state) },
    { h: 'Count', num: true, f: (r) => num(r.count) },
    { h: 'Avg wait', num: true, f: (r) => ms(r.avgWaitMs) },
    { h: 'Max wait', num: true, f: (r) => ms(r.maxWaitMs) },
    { h: 'Avg run', num: true, f: (r) => ms(r.avgRunMs) },
    { h: 'Max run', num: true, f: (r) => ms(r.maxRunMs) },
  ], s.recentByKind ?? [], { empty: 'Nothing finished in this window.' }));
}
