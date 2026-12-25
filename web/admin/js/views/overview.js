/**
 * Overview: live platform counts, server-side request timelines, queue load,
 * this process and the warm instances, and enabled services.
 *
 * The view of OverviewPresenter: refresh() asks the presenter for data and
 * the derived model, then runs a list of small panel painters, one per slot
 * group (Composite); adding a panel means adding one painter to PANELS.
 */
import { on } from '../../../js/core/dom.js';
import { sparkline, timelineChart } from '../charts.js';
import { dur, ms, num, windowLabel } from '../format.js';
import { STATS_WINDOWS } from '../model/requests.js';
import { OverviewPresenter, OverviewTrend, overviewModel } from '../presenters/overview.js';
import { bar, empty, h, kpi, mount, options, pill, slot, table } from '../ui.js';
import { instancesTable, processCard } from '../widgets/instances.js';

/** Kept across visits so the job trend survives switching sections (request charts come from the server). */
const trend = new OverviewTrend();

export default {
  id: 'overview',
  title: 'Overview',
  live: true,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    const presenter = new OverviewPresenter({ api, trend });
    ctx.onCleanup(on(host, 'change', '[data-filter=window]', (event, select) => {
      presenter.setWindow(select.value);
      ctx.refresh();
    }));

    return {
      async refresh({ first }) {
        const data = await presenter.load(signal);
        if (first || !host.querySelector('#ov-kpis')) mount(host, skeleton());
        render(host, data, overviewModel(data, presenter.window));
      },
    };
  },
};

function skeleton() {
  return h`
    <div class="toolbar">
      <label class="field-inline">Window <select class="select" data-filter="window">${options(STATS_WINDOWS, trend.window)}</select></label>
      <span class="grow"></span><span class="muted" id="ov-asof"></span>
    </div>
    <div id="ov-kpis" class="grid kpis"></div>
    <div class="grid three">
      <div class="card"><h3>Requests <a href="/admin/requests" data-goto="requests">Open</a></h3><div id="ov-t1"></div></div>
      <div class="card"><h3>Failed requests <span class="muted small">4xx + 5xx</span></h3><div id="ov-t2"></div></div>
      <div class="card"><h3>Average response time</h3><div id="ov-t5"></div></div>
    </div>
    <div class="grid two">
      <div class="card"><h3>Jobs running <span class="muted small">since this page opened</span></h3><div id="ov-t3"></div></div>
      <div class="card"><h3>Jobs waiting <span class="muted small">since this page opened</span></h3><div id="ov-t4"></div></div>
    </div>
    <div class="grid two">
      <div class="card"><h3>This instance</h3><div id="ov-process"></div></div>
      <div class="card"><h3>Warm instances</h3><div id="ov-instances"></div></div>
    </div>
    <div class="grid two">
      <div class="card"><h3>Job queue <a href="/admin/jobs" data-goto="jobs">Open</a></h3><div id="ov-queue"></div></div>
      <div class="card"><h3>Services <a href="/admin/services" data-goto="services">Open</a></h3><div id="ov-services"></div></div>
    </div>
    <div class="card"><h3>Busiest endpoints <span class="muted" id="ov-routes-window"></span></h3><div id="ov-routes"></div></div>`;
}

/** Panel painters, run in order on every refresh. */
const PANELS = [paintKpis, paintTimelines, paintHosts, paintTrend, paintQueue, paintServices, paintRoutes];

function render(host, data, model) {
  PANELS.forEach((paint) => paint(host, data, model));
}

function paintKpis(host, data, model) {
  slot(host, 'ov-asof', `as of ${new Date(data.asOf ?? Date.now()).toLocaleTimeString()}`);
  slot(host, 'ov-kpis', [...countKpis(data.counts ?? {}), ...jobKpis(data.jobs, model), ...requestKpis(data.requests, model),
    limitsKpi(data.rateLimits, model)]);
}

function countKpis({ users, exams, meetings }) {
  return [
    users ? kpi('Registered users', num(users.users),
      `${num(users.activeUsers)} active \u00b7 ${num(users.suspendedUsers)} suspended \u00b7 ${num(users.pendingSignups)} pending`)
      : kpi('Users', '\u2014', 'identity service off'),
    exams ? kpi('Live exams', num(exams.live), `${num(exams.waiting)} waiting \u00b7 ${num(exams.exams)} total`)
      : kpi('Exams', '\u2014', 'exam service off'),
    exams ? kpi('Exam students', num(exams.participants), 'across all rooms') : '',
    meetings ? kpi('Meeting rooms', num(meetings.meetings), `${num(meetings.participants)} participants`)
      : kpi('Meetings', '\u2014', 'meeting service off'),
  ];
}

function jobKpis(jobs, { tones }) {
  return [
    jobs ? kpi('Jobs running', `${num(jobs.running)} / ${num(jobs.slots)}`, `${num(jobs.queued)} waiting`, tones.jobs)
      : kpi('Jobs', '\u2014', 'jobs service off'),
    jobs ? kpi('Oldest waiting job', dur(jobs.oldestWaitingSeconds), `${num(jobs.throughputPerMinute, 1)} jobs/min`, tones.oldest) : '',
  ];
}

function requestKpis(req, { perMinute, errorRate, tones }) {
  return [
    req ? kpi(`Requests (${windowLabel(req.windowSeconds)})`, num(req.requests), `${num(perMinute, 1)} / min`) : '',
    req ? kpi('Server errors', num(req.serverErrors), `${num(errorRate, 2)}% of requests`, tones.errors) : '',
    req ? kpi('Latency p50', ms(req.p50Ms), h`p95 ${ms(req.p95Ms)}`) : kpi('Requests', '\u2014', 'telemetry unavailable'),
  ];
}

function limitsKpi(limits, { tones }) {
  return limits ? kpi('Rate limiting', limits.enabled ? pill('on', 'good') : pill('off', 'warn'),
    `${num(Object.keys(limits.rules ?? {}).length)} rules${limits.envEnabled === false ? ' \u00b7 off by env' : ''}`,
    tones.limits) : '';
}

function paintTimelines(host, { requests: req }) {
  const points = req?.timeline ?? [];
  const bucketSeconds = req?.bucketSeconds ?? 60;
  const unavailable = empty('Request telemetry is unavailable.');
  slot(host, 'ov-t1', req ? timelineChart(points, { key: 'requests', label: 'requests', format: (v) => num(v), bucketSeconds }) : unavailable);
  slot(host, 'ov-t2', req ? timelineChart(points, { key: 'failures', label: 'failed', format: (v) => num(v), toneName: 'bad', bucketSeconds }) : unavailable);
  slot(host, 'ov-t5', req ? timelineChart(points, { key: 'avgMs', label: 'avg', format: ms, toneName: 'info', bucketSeconds, summary: 'latest' }) : unavailable);
}

function paintHosts(host, data) {
  slot(host, 'ov-process', processCard(data.process));
  slot(host, 'ov-instances', data.instances ? instancesTable(data.instances) : empty('Instance heartbeats are unavailable.'));
}

function paintTrend(host) {
  slot(host, 'ov-t3', sparkline(trend.running, { format: (v) => num(v) }));
  slot(host, 'ov-t4', sparkline(trend.queued, { format: (v) => num(v), toneName: 'warn' }));
}

function paintQueue(host, { jobs }, { busy }) {
  slot(host, 'ov-queue', jobs ? h`
    <div class="meter-row">${bar(busy, busy >= 1 ? 'warn' : '')}
      <div class="muted">${num(jobs.running)} of ${num(jobs.slots)} slots busy
        ${jobs.enabled ? '' : h` \u00b7 ${pill('queue off', 'warn')}`}</div></div>
    ${table([
      { h: 'Kind', f: ([kind]) => kind },
      { h: 'Running', num: true, f: ([, s]) => num(s.running ?? 0) },
      { h: 'Waiting', num: true, f: ([, s]) => num(s.queued ?? 0) },
    ], Object.entries(jobs.byKind ?? {}), { empty: 'The queue is idle.' })}` : empty('The jobs service is not enabled.'));
}

function paintServices(host, { services }) {
  const caps = services?.capabilities ?? {};
  slot(host, 'ov-services', h`
    <div class="pills">${Object.entries(caps).map(([name, on]) => pill(name, on ? 'good' : ''))}</div>
    <p class="muted small">Running in this app: ${(services?.enabled ?? []).join(', ') || '\u2014'}</p>`);
}

function paintRoutes(host, { requests: req }) {
  slot(host, 'ov-routes-window', req ? `(${windowLabel(req.windowSeconds)})` : '');
  const routes = req?.topRoutes ?? [];
  const top = Math.max(1, ...routes.map((r) => r.count));
  slot(host, 'ov-routes', table([
    { h: 'Endpoint', f: (r) => h`<span class="mono">${r.route}</span>` },
    { h: 'Requests', num: true, f: (r) => num(r.count) },
    { h: 'Share', f: (r) => bar(r.count / top) },
  ], routes, { empty: 'No requests in this window.' }));
}
