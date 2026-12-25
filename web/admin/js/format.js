/**
 * Pure formatting helpers for the operations console (no DOM, unit-tested).
 * Every helper turns missing values into an em dash so tables never show
 * "undefined" or "NaN".
 */

export const DASH = '\u2014';

const isMissing = (value) => value === null || value === undefined || value === '';

/** A finite number, or null for missing / non-numeric values (chart gaps, optional metrics). */
export const finite = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** A value or an em dash when it is missing. */
export const dash = (value) => (isMissing(value) ? DASH : value);

/**
 * A locale-formatted number.
 * @param {*} value
 * @param {number} [digits] maximum fraction digits
 */
export function num(value, digits = 0) {
  if (isMissing(value) || Number.isNaN(Number(value))) return DASH;
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: digits });
}

/** Milliseconds, e.g. "4.2 ms", "830 ms", "2.4 s". */
export function ms(value) {
  if (isMissing(value) || Number.isNaN(Number(value))) return DASH;
  const n = Number(value);
  if (n >= 10000) return `${num(n / 1000, 0)} s`;
  if (n >= 1000) return `${num(n / 1000, 1)} s`;
  return `${num(n, n < 10 ? 1 : 0)} ms`;
}

/** Byte sizes in binary units, e.g. "1.5 KB". */
export function bytes(value) {
  if (isMissing(value) || Number.isNaN(Number(value))) return DASH;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = Number(value);
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(n < 10 && i ? 1 : 0)} ${units[i]}`;
}

/**
 * A Date from an ISO string (with or without zone; zone-less means UTC),
 * epoch seconds or epoch milliseconds. Null when unparseable.
 */
export function toDate(value) {
  if (isMissing(value)) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value))) {
    const n = Number(value);
    return new Date(n < 1e12 ? n * 1000 : n);
  }
  const text = String(value);
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Local date and time, e.g. "12/23/2026, 4:05:00 PM". */
export function when(value) {
  const date = toDate(value);
  return date ? date.toLocaleString() : DASH;
}

/**
 * Relative time, e.g. "12s ago", "5m ago", "3h ago", "2d ago" ("in 5m" for the future).
 * @param {*} value
 * @param {number} [now] epoch ms (for tests)
 */
export function ago(value, now = Date.now()) {
  const date = toDate(value);
  if (!date) return DASH;
  const delta = Math.round((now - date.getTime()) / 1000);
  const span = Math.abs(delta);
  let text;
  if (span < 60) text = `${span}s`;
  else if (span < 3600) text = `${Math.round(span / 60)}m`;
  else if (span < 86400) text = `${Math.round(span / 3600)}h`;
  else text = `${Math.round(span / 86400)}d`;
  return delta < -5 ? `in ${text}` : `${text} ago`;
}

/** A duration in seconds, e.g. "45s", "3m 20s", "2h 5m". */
export function dur(seconds) {
  if (isMissing(seconds) || Number.isNaN(Number(seconds))) return DASH;
  const s = Math.max(0, Math.round(Number(seconds)));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** A window length for labels: 900 -> "15 min", 3600 -> "1 h", 86400 -> "24 h". */
export function windowLabel(seconds) {
  const s = Number(seconds) || 0;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

const TONES = {
  live: 'good', running: 'good', done: 'good', healthy: 'good', active: 'good', success: 'good',
  configured: 'good', enabled: 'good', true: 'good', ready: 'good',
  waiting: 'info', queued: 'info', memory: 'info', building: 'info',
  superseded: 'warn', suspended: 'warn', denied: 'warn', custom: 'info',
  failed: 'bad', down: 'bad', error: 'bad', disabled: 'warn',
};

/** Badge tone for a status word: "good" | "info" | "warn" | "bad" | "". */
export const tone = (status) => TONES[String(status ?? '').toLowerCase()] ?? '';

/** Badge tone for an HTTP status code. */
export function httpTone(status) {
  const code = Number(status);
  if (code >= 500) return 'bad';
  if (code === 429) return 'warn';
  if (code >= 400) return 'warn';
  return code ? 'good' : '';
}

/**
 * Split a telemetry subject ("user:<id>", "ip:<address>") into its parts.
 * @returns {{kind: string, id: string}}
 */
export function parseSubject(subject) {
  const text = String(subject ?? '');
  const at = text.indexOf(':');
  if (at <= 0) return { kind: '', id: text };
  return { kind: text.slice(0, at), id: text.slice(at + 1) };
}

/** Sustained rate of a token bucket refilling one token every `every` seconds. */
export function perMinute(every) {
  const n = Number(every);
  return n > 0 ? 60 / n : 0;
}

/** A fraction clamped to 0..1 (0 when the total is missing or zero). */
export function fraction(part, total) {
  const p = Number(part) || 0;
  const t = Number(total) || 0;
  return t > 0 ? Math.max(0, Math.min(1, p / t)) : 0;
}

/** Shorten long identifiers for table cells, keeping the start. */
export function shortId(id, length = 12) {
  const text = String(id ?? '');
  return text.length > length ? `${text.slice(0, length)}\u2026` : text;
}

/** Title-case a role or snake-case word: "super_admin" -> "Super admin". */
export function humanize(word) {
  const text = String(word ?? '').replace(/[_.-]+/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}
