/** Pure process / instance view models (no DOM): CPU, memory, load and uptime labels and totals. */
import { DASH, bytes, dur, finite, num } from '../format.js';

/** "12% · 4 cores" style CPU text for a process snapshot. */
export function cpuLabel(p) {
  const cpu = finite(p?.cpuPercent);
  const cores = finite(p?.cpuCount);
  return `${cpu === null ? DASH : `${num(cpu, 1)}%`}${cores ? ` \u00b7 ${num(cores)} cores` : ''}`;
}

/** Resident memory with its limit or host context, e.g. "180 MB of 1024 MB" or "180 MB (peak)". */
export function memoryLabel(p) {
  if (finite(p?.rssBytes) === null) return DASH;
  let text = bytes(p.rssBytes);
  if (p.rssSource === 'peak') text += ' (peak)';
  if (finite(p.memoryLimitMb)) text += ` of ${num(p.memoryLimitMb)} MB`;
  return text;
}

/** Host memory "3.1 GB free of 16 GB", or a dash when the platform does not say. */
export function hostMemoryLabel(p) {
  if (finite(p?.memoryTotalBytes) === null) return DASH;
  return `${bytes(p.memoryAvailableBytes)} free of ${bytes(p.memoryTotalBytes)}`;
}

/** Load average "0.42 / 0.30 / 0.21" (not available on Windows). */
export const loadLabel = (p) => (Array.isArray(p?.loadAverage) ? p.loadAverage.map((v) => Number(v).toFixed(2)).join(' / ') : DASH);

/** Totals across instance heartbeats. */
export function instanceTotals(instances) {
  const rows = instances ?? [];
  return {
    count: rows.length,
    requests: rows.reduce((sum, i) => sum + (Number(i.requestsServed) || 0), 0),
    failures: rows.reduce((sum, i) => sum + (Number(i.failuresServed) || 0), 0),
    rssBytes: rows.reduce((sum, i) => sum + (Number(i.rssBytes) || 0), 0),
    oldestUptime: rows.length ? Math.max(...rows.map((i) => Number(i.uptimeSeconds) || 0)) : 0,
  };
}

/** "2h 5m" uptime text. */
export const uptimeLabel = (p) => dur(p?.uptimeSeconds);
