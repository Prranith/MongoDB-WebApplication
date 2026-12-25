/**
 * Charts for the console.
 *
 * timelineChart() draws a series the server bucketed (requests, failures,
 * latency per bucket over the chosen window). Series/sparkline() remain for
 * numbers that only exist as live samples (jobs running and waiting).
 */
import { bucketLabel, seriesPath, seriesStats, timelineValues } from './model/series.js';
import { h } from './ui.js';

/** A bounded list of the most recent numeric samples. */
export class Series {
  /** @param {number} [capacity] samples kept (60 x 5 s = 5 minutes) */
  constructor(capacity = 60) {
    this.capacity = capacity;
    this.values = [];
  }

  /** Add a sample; missing values are skipped. */
  push(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) return;
    this.values.push(Number(value));
    if (this.values.length > this.capacity) this.values.splice(0, this.values.length - this.capacity);
  }

  clear() {
    this.values = [];
  }
}

/**
 * SVG path data for a sparkline.
 * @param {number[]} values
 * @param {number} width
 * @param {number} height
 * @returns {{line: string, area: string, max: number}} empty paths for < 2 values
 */
export function sparkPath(values, width, height) {
  if (!values || values.length < 2) return { line: '', area: '', max: Math.max(0, ...(values ?? [])) };
  const max = Math.max(...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const step = width / (values.length - 1);
  const x = (i) => +(i * step).toFixed(1);
  const y = (v) => +(height - ((v - min) / span) * (height - 2) - 1).toFixed(1);
  const points = values.map((v, i) => `${x(i)},${y(v)}`);
  const line = `M${points.join('L')}`;
  const area = `${line}L${x(values.length - 1)},${height}L0,${height}Z`;
  return { line, area, max };
}

/**
 * A sparkline card body: the latest value and its trend.
 * @param {Series} series
 * @param {{format?: (v: number) => string, toneName?: string}} [options]
 */
export function sparkline(series, { format = String, toneName = '' } = {}) {
  const width = 240;
  const height = 48;
  const { line, area, max } = sparkPath(series.values, width, height);
  const latest = series.values.at(-1);
  return h`<div class="spark ${toneName ? `spark-${toneName}` : ''}">
    <div class="spark-value">${latest === undefined ? '\u2014' : format(latest)}</div>
    ${line ? h`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
      <path class="spark-area" d="${area}"/><path class="spark-line" d="${line}"/></svg>
      <div class="spark-meta muted">peak ${format(max)} \u00b7 ${series.values.length} samples</div>`
    : h`<div class="spark-meta muted">Collecting samples\u2026</div>`}
  </div>`;
}

/**
 * A chart of one key of a server timeline, with its latest and peak values,
 * the window's first and last bucket times, and a native tooltip per bucket.
 * @param {{t: string}[]} points timeline from the server
 * @param {{key: string, label: string, format?: (v: number) => string, toneName?: string,
 *          bucketSeconds?: number, summary?: 'total'|'latest'}} options
 */
export function timelineChart(points, { key, label, format = String, toneName = '', bucketSeconds = 60,
  summary = 'total' } = {}) {
  const width = 300;
  const height = 64;
  const values = timelineValues(points, key);
  if (!values.length) return h`<div class="spark-meta muted">No data in this window.</div>`;
  const { line, area, x } = seriesPath(values, width, height);
  const stats = seriesStats(values);
  const slot = values.length > 1 ? width / (values.length - 1) : width;
  const headline = summary === 'total' ? stats.total : stats.latest;
  return h`<div class="spark timeline ${toneName ? `spark-${toneName}` : ''}">
    <div class="spark-value">${headline === null ? '\u2014' : format(headline)}
      <span class="muted small">${summary === 'total' ? 'in window' : 'latest'}</span></div>
    <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${label} over time">
      <path class="spark-area" d="${area}"/><path class="spark-line" d="${line}"/>
      ${values.map((v, i) => h`<rect class="spark-hit" x="${Math.max(0, x(i) - slot / 2)}" y="0" width="${slot}" height="${height}">
        <title>${bucketLabel(points[i].t, bucketSeconds)}: ${v === null ? '\u2014' : format(v)} ${label}</title></rect>`)}
    </svg>
    <div class="spark-meta muted timeline-axis"><span>${bucketLabel(points[0].t, bucketSeconds)}</span>
      <span>peak ${format(stats.peak || 0)}</span>
      <span>${bucketLabel(points.at(-1).t, bucketSeconds)}</span></div>
  </div>`;
}
