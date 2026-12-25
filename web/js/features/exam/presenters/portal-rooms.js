/**
 * The portal's room memory (presenter, MVP): which exams the signed-in user
 * can continue (one per role), their live status, and the recent rooms not
 * already listed under "Your exams". `refresh()` checks each remembered room
 * with the server and forgets the ones that are over for this user (finished,
 * removed, deleted or no longer theirs). DOM-free: the exams client, the
 * room memory and the current user are injected.
 */
import { notListed } from '../model/my-exams.js';

const ROLES = Object.freeze(['mentor', 'participant']);

export class PortalRooms {
  #exams;
  #rooms;
  #user;
  #statuses = new Map();
  #listed = [];

  /**
   * @param {{exams: {status: (roomId: string) => Promise<object>},
   *          rooms: import('../services/active-exams.js').ActiveExams, user: () => object|null}} deps
   */
  constructor({ exams, rooms, user }) {
    this.#exams = exams;
    this.#rooms = rooms;
    this.#user = user;
  }

  /** Rooms shown under "Your exams"; they are left out of "Recent rooms". */
  setListed(items) { this.#listed = items ?? []; }

  /** [[role, entry, status]] the user can continue. */
  active() {
    const user = this.#user();
    if (!user) return [];
    return ROLES.map((role) => [role, this.#rooms.active(user.id, role)])
      .filter(([, entry]) => entry)
      .map(([role, entry]) => [role, entry, this.#statuses.get(entry.roomId)]);
  }

  /** Recent rooms not already listed under "Your exams". */
  recent() {
    const user = this.#user();
    if (!user) return [];
    return notListed(this.#rooms.recent(user.id), this.#listed);
  }

  /** Check every continuable room with the server; resolves when done (false if aborted). */
  async refresh(signal) {
    const user = this.#user();
    for (const [, entry] of this.active()) {
      if (signal?.aborted) return false;
      await this.#check(user, entry, signal);
    }
    return !signal?.aborted;
  }

  async #check(user, entry, signal) {
    try {
      const status = await this.#exams.status(entry.roomId);
      if (signal?.aborted) return;
      this.#statuses.set(entry.roomId, status.status);
      if (status.me?.finished || status.me?.removed) this.#rooms.forget(user.id, entry.roomId);
    } catch (error) {
      if (signal?.aborted) return;
      if (error?.status === 404 || error?.status === 403) {
        this.#rooms.forget(user.id, entry.roomId, { everywhere: error.status === 404 });
      }
    }
  }
}
