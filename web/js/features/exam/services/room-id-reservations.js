/**
 * Room numbers for new exams (Gateway over the room registry client). The
 * create form reserves a number up front so the mentor can share the invite
 * link before the exam exists. `available` is false while the registry is
 * off; the server then assigns a number on create.
 */
export class RoomIdReservations {
  #api;
  #enabled;

  /**
   * @param {{reserve: Function}|null} api  ctx.api.roomIds
   * @param {{enabled?: () => boolean}} [options]
   */
  constructor(api, { enabled = () => true } = {}) {
    this.#api = api ?? null;
    this.#enabled = enabled;
  }

  get available() {
    return Boolean(this.#api) && this.#enabled();
  }

  /** @returns {Promise<{roomId: string, display: string, token: string, expiresAt: string}>} */
  reserve() {
    return this.#api.reserve('exam');
  }
}
