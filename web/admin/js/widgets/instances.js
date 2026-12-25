/**
 * Process panels shared by the overview: the instance answering this request
 * and every warm instance that sent a heartbeat in the last ten minutes.
 * CPU and memory come from the standard library, so some numbers are missing
 * on some platforms (load average on Windows, host memory off Linux/Windows).
 */
import { ago, dash, ms, num, shortId, when } from '../format.js';
import { cpuLabel, hostMemoryLabel, instanceTotals, loadLabel, memoryLabel, uptimeLabel } from '../model/process.js';
import { empty, h, kv, pill, table } from '../ui.js';

/** Key numbers of one process snapshot. */
export function processCard(p) {
  if (!p) return empty('Process numbers are not available in this deployment.');
  return kv([
    ['Instance', h`<span class="mono">${shortId(p.instance ?? '', 16)}</span> ${pill(p.region ?? 'local', 'info')}`],
    ['CPU', cpuLabel(p)],
    ['Memory', memoryLabel(p)],
    ['Host memory', hostMemoryLabel(p)],
    ['Load average', loadLabel(p)],
    ['Uptime', h`${uptimeLabel(p)} <span class="muted small">since ${when(p.startedAt)}</span>`],
    ['Served', `${num(p.requestsServed ?? 0)} requests \u00b7 ${num(p.failuresServed ?? 0)} failed \u00b7 avg ${ms(p.avgMs)}`],
    ['Runtime', `Python ${dash(p.python)} \u00b7 ${dash(p.platform)} \u00b7 pid ${dash(p.pid)} \u00b7 ${num(p.threads ?? 0)} threads`],
  ]);
}

/** Every warm instance, newest heartbeat first. */
export function instancesTable(rows) {
  const list = rows ?? [];
  const totals = instanceTotals(list);
  return h`<p class="muted small">${num(totals.count)} warm instance${totals.count === 1 ? '' : 's'}
      \u00b7 ${num(totals.requests)} requests served \u00b7 ${num(totals.failures)} failed</p>
    ${table([
      { h: 'Instance', f: (i) => h`<span class="mono">${shortId(i.instance ?? '', 12)}</span>${i.current ? h` ${pill('this one', 'good')}` : ''}` },
      { h: 'Region', f: (i) => dash(i.region) },
      { h: 'CPU', f: (i) => cpuLabel(i) },
      { h: 'Memory', f: (i) => memoryLabel(i) },
      { h: 'Uptime', f: (i) => uptimeLabel(i) },
      { h: 'Requests', num: true, f: (i) => num(i.requestsServed ?? 0) },
      { h: 'Failed', num: true, f: (i) => (i.failuresServed ? h`<span class="text-bad">${num(i.failuresServed)}</span>` : '0') },
      { h: 'Avg', num: true, f: (i) => ms(i.avgMs) },
      { h: 'Heartbeat', f: (i) => h`<span title="${when(i.lastSeen)}">${ago(i.lastSeen)}</span>` },
    ], list, { empty: 'No instance has reported in the last ten minutes.' })}`;
}
