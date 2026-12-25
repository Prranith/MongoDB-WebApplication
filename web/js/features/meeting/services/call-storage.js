/**
 * What the meeting remembers in the browser:
 *  - the active call, per tab (sessionStorage), so a reload rejoins it;
 *  - the create-form draft (title, name), per tab;
 *  - the last room joined (localStorage), to prefill the join form.
 * Storage failures (private mode, quota) are ignored.
 *
 * Repository: one instance is built by the feature's composition root and
 * handed to the controllers and pages that need it; nothing imports storage
 * directly. The key names and namespaces are part of the stored format.
 */
import { LocalStore } from '../../../core/storage.js';

const ACTIVE_KEY = 'active-call';
const DRAFT_KEY = 'create-draft';
const LAST_ROOM_KEY = 'lastRoom';
export const RESUME_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export class CallStorage {
  #local;
  #tab;

  /**
   * @param {object} [stores]
   * @param {{get: Function, set: Function, remove: Function}} [stores.local]  persistent store
   * @param {{get: Function, set: Function, remove: Function}} [stores.tab]    per-tab store
   */
  constructor({ local = new LocalStore('meeting'), tab = new LocalStore('meeting', { scope: 'session' }) } = {}) {
    this.#local = local;
    this.#tab = tab;
    /** The create-form draft port ({load, save, clear}) the create page uses. */
    this.drafts = Object.freeze({
      /** @returns {{title?: string, name?: string}} */
      load: () => this.#tab.get(DRAFT_KEY, {}) ?? {},
      /** @param {{title: string, name: string}} draft */
      save: (draft) => this.#tab.set(DRAFT_KEY, draft),
      clear: () => this.#tab.remove(DRAFT_KEY),
    });
  }

  /** @param {{roomId: string, peerId: string, name: string}} call */
  rememberActiveCall({ roomId, peerId, name }) {
    this.#tab.set(ACTIVE_KEY, { roomId, peerId, name, savedAt: Date.now() });
  }

  /** @returns {{roomId: string, peerId: string, name: string}|null} a recent active call of this tab */
  activeCall() {
    const saved = this.#tab.get(ACTIVE_KEY);
    if (!saved?.roomId || !saved?.peerId) return null;
    if (Date.now() - Number(saved.savedAt || 0) > RESUME_MAX_AGE_MS) return null;
    return saved;
  }

  forgetActiveCall() {
    this.#tab.remove(ACTIVE_KEY);
  }

  rememberLastRoom(roomId) {
    this.#local.set(LAST_ROOM_KEY, roomId);
  }

  /** @returns {string} */
  lastRoom() {
    return this.#local.get(LAST_ROOM_KEY, '');
  }
}
