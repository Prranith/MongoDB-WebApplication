/**
 * Server-side request insights for the Requests section: window KPIs, request,
 * failure and latency timelines, slowest endpoints, and failures over the last
 * hours grouped by user and by endpoint. Everything is computed by the server
 * over the whole request log, not just the rows loaded in the table below.
 */
import { timelineChart } from '../charts.js';
import { ago, httpTone, ms, num, when, windowLabel } from '../format.js';
import { FAILURE_HOURS, STATS_WINDOWS, failureCallers } from '../model/requests.js';
import { h, kpi, openLink, options, pill, slot, table } from '../ui.js';

/** Panel markup; `state` holds the selected window and hours. */
export const insightsSkeleton = (state) => h`
  <div class="toolbar">
    <label class="field-inline">Window <select class="select auto" data-insight="window">${options(STATS_WINDOWS, state.window)}</select></label>
    <span class="muted small" id="ri-note"></span>
  </div>
  <div id="ri-kpis" class="grid kpis"></div>
  <div class="grid three">
    <div class="card"><h3>Requests</h3><div id="ri-t-requests"></div></div>
    <div class="card"><h3>Failed requests <span class="muted small">4xx + 5xx</span></h3><div id="ri-t-failures"></div></div>
    <div class="card"><h3>Response time <span class="muted small">avg per bucket</span></h3><div id="ri-t-latency"></div></div>
  </div>
  <div class="card"><h3>Slowest endpoints <span class="muted" id="ri-slow-window"></span></h3><div id="ri-slowest"></div></div>
  <div class="toolbar">
    <label class="field-inline">Failures in the last <select class="select auto" data-insight="hours">${options(FAILURE_HOURS, state.hours)}</select></label>
    <span class="muted small" id="ri-fail-note"></span>
  </div>
  <div class="grid two">
    <div class="card"><h3>Failed requests by user</h3><div id="ri-callers"></div></div>
    <div class="card"><h3>Failed requests by endpoint</h3><div id="ri-routes"></div></div>
  </div>`;

/** Fill the window panels from GET /requests/summary. */
export function paintSummary(host, s) {
  const bucketSeconds = s.bucketSeconds ?? 60;
  const points = s.timeline ?? [];
  slot(host, 'ri-note', `${windowLabel(s.windowSeconds)} in ${windowLabel(bucketSeconds)} buckets`
    + `${s.truncated ? ' \u00b7 busiest window: only the newest rows were counted' : ''}`);
  slot(host, 'ri-kpis', [
    kpi('Requests', num(s.requests), `${num(s.requestsPerMinute, 1)} / min \u00b7 ${num(s.activeCallers)} callers`),
    kpi('Failed', num(s.failures), `${num(s.errorRate, 2)}% of requests`, s.errorRate > 5 ? 'bad' : s.errorRate > 1 ? 'warn' : ''),
    kpi('Server errors', num(s.serverErrors), '5xx', s.serverErrors ? 'bad' : ''),
    kpi('Client errors', num(s.clientErrors), `${num(s.rateLimited)} rate-limited`, s.rateLimited ? 'warn' : ''),
    kpi('Latency p50', ms(s.p50Ms), h`avg ${ms(s.avgMs)}`),
    kpi('Latency p95', ms(s.p95Ms), h`p99 ${ms(s.p99Ms)}`),
  ]);
  slot(host, 'ri-t-requests', timelineChart(points, { key: 'requests', label: 'requests', format: (v) => num(v), bucketSeconds }));
  slot(host, 'ri-t-failures', timelineChart(points, {
    key: 'failures', label: 'failed', format: (v) => num(v), toneName: 'bad', bucketSeconds,
  }));
  slot(host, 'ri-t-latency', timelineChart(points, {
    key: 'avgMs', label: 'avg', format: ms, toneName: 'info', bucketSeconds, summary: 'latest',
  }));
  slot(host, 'ri-slow-window', `(${windowLabel(s.windowSeconds)}, by p95)`);
  slot(host, 'ri-slowest', table([
    { h: 'Endpoint', wrap: true, f: (r) => h`<span class="mono">${r.route}</span>` },
    { h: 'Requests', num: true, f: (r) => num(r.count) },
    { h: 'Failed', num: true, f: (r) => (r.failures ? h`<span class="text-bad">${num(r.failures)}</span>` : '0') },
    { h: 'Avg', num: true, f: (r) => ms(r.avgMs) },
    { h: 'p95', num: true, f: (r) => ms(r.p95Ms) },
    { h: 'Max', num: true, f: (r) => ms(r.maxMs) },
  ], s.slowest ?? [], { empty: 'No requests in this window.' }));
}

/** Fill the failure tables from GET /requests/failures. */
export function paintFailures(host, report) {
  slot(host, 'ri-fail-note', `${num(report.total ?? 0)} failed requests since ${when(report.since)}`
    + `${report.truncated ? ' (newest rows only)' : ''}`);
  slot(host, 'ri-callers', table([
    { h: 'User', f: (c) => (c.userId ? h`${openLink('user', c.userId, c.label)}${c.sub ? h`<div class="muted small">${c.sub}</div>` : ''}`
      : h`<span class="mono muted">${c.label}</span>`) },
    { h: 'Failed', num: true, f: (c) => num(c.count) },
    { h: '5xx', num: true, f: (c) => (c.serverErrors ? h`<span class="text-bad">${num(c.serverErrors)}</span>` : '0') },
    { h: '4xx', num: true, f: (c) => num(c.clientErrors) },
    { h: 'Last', f: (c) => h`<span title="${when(c.last)}">${ago(c.last)}</span>` },
    { h: 'Last error', wrap: true, f: (c) => h`<span class="small">${c.lastError}</span>
      ${c.subject ? h` <a href="#" class="small" data-filter-subject="${c.subject}">show requests</a>` : ''}` },
  ], failureCallers(report), { empty: 'No failed requests in this period.' }));
  slot(host, 'ri-routes', table([
    { h: 'Endpoint', wrap: true, f: (r) => h`<span class="mono">${r.route}</span>` },
    { h: 'Status', f: (r) => pill(r.status, httpTone(r.status)) },
    { h: 'Count', num: true, f: (r) => num(r.count) },
    { h: 'Last', f: (r) => h`<span title="${when(r.last)}">${ago(r.last)}</span>` },
    { h: 'Last error', wrap: true, f: (r) => h`<span class="small">${r.lastError}</span>` },
  ], report.byRoute ?? [], { empty: 'No failed requests in this period.' }));
}
