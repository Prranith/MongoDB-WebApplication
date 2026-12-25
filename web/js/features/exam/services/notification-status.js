/**
 * Delivery state of an exam's e-mails (Gateway over the notification
 * service client). `available` is false while the service is off, so the
 * console hides the e-mail actions.
 */
export class NotificationStatus {
  #api;
  #enabled;

  /**
   * @param {{examStatus: Function}|null} api  ctx.api.notifications
   * @param {{enabled?: () => boolean}} [options]
   */
  constructor(api, { enabled = () => true } = {}) {
    this.#api = api ?? null;
    this.#enabled = enabled;
  }

  get available() {
    return Boolean(this.#api) && this.#enabled();
  }

  /** @returns {Promise<{scheduled, started, details, results}>} each {state, sentAt, error}|null */
  examStatus(roomId) {
    return this.#api.examStatus(roomId);
  }
}
