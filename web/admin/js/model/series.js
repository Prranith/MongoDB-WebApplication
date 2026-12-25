/**
 * Pure chart geometry and statistics for server timelines (no DOM,
 * unit-tested). charts.js turns these into SVG markup.
 */
import { finite, toDate } from '../format.js';

/**
 * One numeric series from timeline points; missing values stay null (gaps).
 * @param {{t: string}[]} points
 * @param {string} key e.g. "requests", "failures", "avgMs"
 */
export const timelineValues = (points, key) => (points ?? []).map((p) => finite(p?.[key]));

/**
 * SVG path data for a series with gaps: the line breaks at nulls, the area treats them as 0.
 * @param {(number|null)[]} values
 * @returns {{line: string, area: string, max: number, x: (i: number) => number}}
 */
export function seriesPath(values, width, height) {
  const present = values.filter((v) => v !== null);
  const max = Math.max(1, ...present);
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  const x = (i) => +(i * step).toFixed(1);
  const y = (v) => +(height - (v / max) * (height - 2) - 1).toFixed(1);
  let line = '';
  let drawing = false;
  values.forEach((v, i) => {
    if (v === null) { drawing = false; return; }
    line += `${drawing ? 'L' : 'M'}${x(i)},${y(v)}`;
    drawing = true;
  });
  const area = values.length > 1
    ? `M0,${height}${values.map((v, i) => `L${x(i)},${y(v ?? 0)}`).join('')}L${x(values.length - 1)},${height}Z` : '';
  return { line: values.length > 1 ? line : '', area, max, x };
}

/**
 * Headline numbers of a series.
 * @returns {{latest: number|null, peak: number, total: number, points: number}}
 */
export function seriesStats(values) {
  const present = values.filter((v) => v !== null);
  return {
    latest: present.length ? present.at(-1) : null,
    peak: present.length ? Math.max(...present) : 0,
    total: present.reduce((sum, v) => sum + v, 0),
    points: values.length,
  };
}

/** A short clock label for a bucket start, in the viewer's zone ("14:05", or "Dec 3" for daily-ish buckets). */
export function bucketLabel(t, bucketSeconds = 60) {
  const date = toDate(t);
  if (!date) return '';
  if (bucketSeconds >= 3 * 3600) return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
