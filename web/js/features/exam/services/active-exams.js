/**
 * Exams this browser remembers per account: the exam you are mentoring or
 * taking right now (resumed after a reload or from the portal) and a short
 * list of recent rooms. Only room ids are stored; everything else is
 * re-fetched from the server.
 */
import { LocalStore } from '../../../core/storage.js';

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_RECENT = 12;

export class ActiveExams {
  #store;
  #now;

  /** @param {{store?: {get, set, remove}, now?: () => number}} [options] */
  constructor({ store = new LocalStore('exam'), now = () => Date.now() } = {}) {
    this.#store = store;
    this.#now = now;
  }

  #key(userId) {
    return `rooms:${userId}`;
  }

  #read(userId) {
    const value = this.#store.get(this.#key(userId), null);
    return value && typeof value === 'object' ? { active: value.active ?? {}, recent: value.recent ?? [] } : { active: {}, recent: [] };
  }

  /**
   * Remember a room for an account.
   * @param {string} userId
   * @param {{roomId: string, role: 'mentor'|'participant', title?: string}} room
   */
  remember(userId, { roomId, role, title = '' }) {
    if (!userId || !roomId) return;
    const data = this.#read(userId);
    const savedAt = this.#now();
    data.active[role] = { roomId, title, savedAt };
    data.recent = [{ roomId, role, title, savedAt }, ...data.recent.filter((r) => r.roomId !== roomId)].slice(0, MAX_RECENT);
    this.#store.set(this.#key(userId), data);
  }

  /** The room an account is mentoring/taking now (≤ 24 h old), or null. */
  active(userId, role) {
    const entry = userId ? this.#read(userId).active[role] : null;
    return entry && this.#now() - Number(entry.savedAt || 0) <= MAX_AGE_MS ? entry : null;
  }

  /** Recent rooms, newest first. */
  recent(userId) {
    return userId ? this.#read(userId).recent : [];
  }

  /** Forget a room (deleted, gone, finished). Without `everywhere` only the active slot is cleared. */
  forget(userId, roomId, { everywhere = false } = {}) {
    if (!userId) return;
    const data = this.#read(userId);
    for (const role of Object.keys(data.active)) if (data.active[role]?.roomId === roomId) delete data.active[role];
    if (everywhere) data.recent = data.recent.filter((r) => r.roomId !== roomId);
    this.#store.set(this.#key(userId), data);
  }
}
