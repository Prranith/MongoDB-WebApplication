/**
 * The browser's time zone, as the backend expects it in request bodies.
 *
 * Pattern: Decorator-style body enricher. withZone applies one merge rule
 * everywhere: values the caller passed win, the browser zone fills the gaps,
 * and the label is always cut to what the server keeps.
 */

/** The server keeps at most 12 characters of the zone label (e.g. "IST", "GMT+5:30"). */
export const MAX_TZ_LABEL = 12;

/** The browser's offset east of UTC in minutes and a short zone label, at `when` (DST-aware). */
export function browserZone(when = new Date()) {
  let label = '';
  try {
    label = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
      .formatToParts(when).find((part) => part.type === 'timeZoneName')?.value ?? '';
  } catch { /* older browsers */ }
  return { tzOffsetMinutes: -when.getTimezoneOffset(), tzLabel: label.slice(0, MAX_TZ_LABEL) };
}

/**
 * `body` plus tzOffsetMinutes/tzLabel. Caller values (not null/undefined) win;
 * the browser zone at `at` fills the rest.
 * @template {object} T
 * @param {T} [body]
 * @param {Date} [at]
 * @returns {T & {tzOffsetMinutes: number, tzLabel: string}}
 */
export function withZone(body = {}, at = new Date()) {
  const zone = browserZone(at);
  return {
    ...body,
    tzOffsetMinutes: body.tzOffsetMinutes ?? zone.tzOffsetMinutes,
    tzLabel: String(body.tzLabel ?? zone.tzLabel).slice(0, MAX_TZ_LABEL),
  };
}
