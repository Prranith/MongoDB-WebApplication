/**
 * Entering one exam room as a student or mentor: open it (the role decides
 * the screen), poll its status, and join it with the student's details. The
 * last details used on an account are remembered on this device, and a joined
 * room is remembered in the account's active rooms. DOM-free: screens receive
 * this through ExamApp instead of calling the exams API client.
 */
import { LocalStore } from '../../../core/storage.js';

export class ExamAccess {
  #exams;
  #rooms;
  #profiles;

  /**
   * @param {{exams: import('../../../api/exams.js').ExamsApi, rooms: import('./active-exams.js').ActiveExams,
   *          profiles?: {get: Function, set: Function}}} deps  profiles: device memory of join details
   */
  constructor({ exams, rooms, profiles = new LocalStore('exam') }) {
    this.#exams = exams;
    this.#rooms = rooms;
    this.#profiles = profiles;
  }

  /** The caller's view of the room (mentor, participant or guest). */
  open(roomId) {
    return this.#exams.get(roomId);
  }

  /** The lightweight status poll (state, schedule, participant count, the caller's standing). */
  status(roomId) {
    return this.#exams.status(roomId);
  }

  /** The details this account last joined with on this device ({} when none). */
  savedProfile(userId) {
    return this.#profiles.get(`profile:${userId}`, {}) ?? {};
  }

  /**
   * Join (or resume) the room; remembers the details and the room on success.
   * @param {string} roomId
   * @param {object} profile  validated join details
   * @param {{userId?: string, title?: string}} who  title: the guest view's title, if it loaded
   */
  async join(roomId, profile, { userId, title = '' } = {}) {
    const result = await this.#exams.join(roomId, profile);
    this.#profiles.set(`profile:${userId}`, profile);
    this.#rooms.remember(userId, { roomId: result.roomId ?? roomId, role: 'participant', title: result.title ?? title });
    return result;
  }
}
