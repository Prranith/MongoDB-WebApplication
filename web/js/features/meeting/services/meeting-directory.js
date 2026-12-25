/**
 * MeetingDirectory (Gateway): the meeting-room calls the pages make before a
 * call starts: reserve a number, create a room, check a room's status. Pages
 * and presenters depend on this, never on the HTTP client.
 */
export class MeetingDirectory {
  #meetings;

  /** @param {import('../../../api/meetings.js').MeetingsApi} meetings  ctx.api.meetings */
  constructor(meetings) {
    this.#meetings = meetings;
  }

  /** Hold a meeting number to share before creating. @returns {Promise<{roomId, display, token, expiresAt}>} */
  reserve() {
    return this.#meetings.reserve();
  }

  /** @returns {Promise<{roomId: string, display: string, title: string, createdAt: string}>} */
  create({ title, roomId, reservationToken }) {
    return this.#meetings.create({ title, roomId, reservationToken });
  }

  /** Public room status (title, participant count); rejects with status 404 when it does not exist. */
  status(roomId) {
    return this.#meetings.status(roomId);
  }
}
