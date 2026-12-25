/** Client for exam email status (/api/v1/notifications). Mentor only. */
import { withZone } from '../core/time-zone.js';

/** Kept for existing imports; the zone helpers live in ../core/time-zone.js. */
export { browserZone } from '../core/time-zone.js';

const base = (examId) => `/api/v1/notifications/exams/${encodeURIComponent(examId)}`;

export class NotificationsApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * Delivery state of each exam email.
   * @returns {Promise<{roomId, scheduled, started, details, results}>} each {state, sentAt, error}|null
   */
  examStatus(examId) {
    return this.#http.get(base(examId));
  }

  /**
   * Re-send the exam details email to the mentor. 502 UPSTREAM_FAILED when mail fails.
   * @returns {Promise<{kind, sentAt, to}>}
   */
  resendDetails(examId, { tzOffsetMinutes, tzLabel } = {}) {
    return this.#http.post(`${base(examId)}/details`, withZone({ tzOffsetMinutes, tzLabel }));
  }
}
