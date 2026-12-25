/** Clock and time formatting for exams (pure; `now` is always passed in or injectable). */

const pad = (n) => String(n).padStart(2, '0');

/** "05:07" or "1:05:07" for a number of seconds (negative shows 00:00). */
export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** "1d 02:03:04" / "04:05" for a duration in milliseconds. */
export function formatCountdown(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const clock = h || days ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return days ? `${days}d ${clock}` : clock;
}

/** Segments for a large countdown: [[value, unit], ...]; days only when needed. */
export function countdownSegments(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const parts = [];
  const days = Math.floor(total / 86400);
  if (days) parts.push([pad(days), 'days']);
  parts.push([pad(Math.floor((total % 86400) / 3600)), 'hrs'], [pad(Math.floor((total % 3600) / 60)), 'min'], [pad(total % 60), 'sec']);
  return parts;
}

/** "12s ago" / "4m ago" / "3h ago" / "2d ago" for an ISO time. */
export function timeAgo(iso, now = Date.now()) {
  const at = Date.parse(iso ?? '');
  if (!Number.isFinite(at)) return '';
  const diff = Math.max(0, Math.floor((now - at) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/** "Mon, 5 Jan, 9:30 AM" in the browser's zone. */
export function formatWhen(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/** The earliest start the server accepts (a minute ahead), rounded up to a whole minute plus one. */
export function earliestStart(now = Date.now()) {
  const date = new Date(now + 2 * 60 * 1000);
  if (date.getSeconds() || date.getMilliseconds()) date.setMinutes(date.getMinutes() + 1);
  date.setSeconds(0, 0);
  return date;
}

/** <input type="datetime-local"> value for a Date, in the browser's zone. */
export function toLocalInput(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Epoch ms of a datetime-local value, or NaN. */
export const fromLocalInput = (value) => (value ? new Date(value).getTime() : NaN);

/**
 * The server's clock as seen from this browser: every response carries
 * serverTime, so countdowns agree with the server even if the PC clock is off.
 */
export class ServerClock {
  #offset = 0;
  #now;

  constructor(now = () => Date.now()) {
    this.#now = now;
  }

  /** Learn the offset from a response's ISO serverTime. */
  sync(serverTimeIso) {
    const at = Date.parse(serverTimeIso ?? '');
    if (Number.isFinite(at)) this.#offset = at - this.#now();
  }

  now() {
    return this.#now() + this.#offset;
  }

  /** Milliseconds until an ISO instant (negative when past). */
  until(iso) {
    const at = Date.parse(iso ?? '');
    return Number.isFinite(at) ? at - this.now() : NaN;
  }
}

/**
 * A deadline from the server's remainingSeconds, kept in local time so it can
 * tick between polls without drifting.
 */
export class Deadline {
  #endsAt = null;
  #now;

  constructor(now = () => Date.now()) {
    this.#now = now;
  }

  /** @param {number|null} remainingSeconds  null clears (untimed exam) */
  set(remainingSeconds) {
    this.#endsAt = remainingSeconds === null || remainingSeconds === undefined || !Number.isFinite(Number(remainingSeconds))
      ? null : this.#now() + Number(remainingSeconds) * 1000;
  }

  get active() {
    return this.#endsAt !== null;
  }

  /** Seconds left (0 when over), or null when untimed. */
  secondsLeft() {
    return this.#endsAt === null ? null : Math.max(0, Math.ceil((this.#endsAt - this.#now()) / 1000));
  }
}

/** Tone for a remaining-time display: 'ok' | 'warning' (≤5 min) | 'critical' (≤1 min). */
export const timeTone = (seconds) => (seconds === null ? 'ok' : seconds <= 60 ? 'critical' : seconds <= 300 ? 'warning' : 'ok');
