/**
 * Reports a participant's proctoring violations (Gateway over the proctoring
 * service client). With the proctoring service off, `available` is false and
 * the paper does not report at all.
 */
export class ProctoringReporter {
  #api;
  #enabled;

  /**
   * @param {{report: Function}|null} api  ctx.api.proctoring
   * @param {{enabled?: () => boolean}} [options]
   */
  constructor(api, { enabled = () => true } = {}) {
    this.#api = api ?? null;
    this.#enabled = enabled;
  }

  get available() {
    return Boolean(this.#api) && this.#enabled();
  }

  /**
   * @param {string} roomId
   * @param {string} studentId
   * @param {'fullscreen_exit'|'copy_paste'} type
   * @returns {Promise<{blocked: boolean, fullscreenExits: number, copyPasteAttempts: number, limits: object}>}
   */
  report(roomId, studentId, type) {
    return this.#api.report(roomId, studentId, type);
  }
}
