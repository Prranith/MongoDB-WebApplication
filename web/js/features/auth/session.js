/**
 * Owns ctx.session for the auth feature: restores it at start-up, records
 * sign-in / sign-out, and announces identity changes on "auth:changed".
 *
 * "auth:changed" fires only when the signed-in identity changes (sign in, sign
 * out, account switch), not on profile edits; views that show profile details
 * watch ctx.session's `user` key instead.
 *
 * Dependencies arrive as narrow ports (Dependency Injection), not the whole
 * AppContext: the session store, the auth API client and the event bus.
 */
import { APP_EVENTS } from '../../contracts/events.js';

export class SessionController {
  #store;
  #auth;
  #events;
  #ready;
  #markReady;

  /**
   * @param {object} deps
   * @param {import('../../core/store.js').Store} deps.store  ctx.session
   * @param {{session: () => Promise<object>, signOut: () => Promise<unknown>}} deps.auth  ctx.api.auth
   * @param {{emit: (type: string, payload?: object) => void}} deps.events  ctx.events
   */
  constructor({ store, auth, events }) {
    this.#store = store;
    this.#auth = auth;
    this.#events = events;
    this.#ready = new Promise((resolve) => { this.#markReady = resolve; });
  }

  get user() {
    return this.#store.get('user');
  }

  /** Resolves once the start-up session check finished (successfully or not). */
  whenReady() {
    return this.#ready;
  }

  /** Ask the server who is signed in. Never throws. */
  async load() {
    let user = null;
    try {
      const session = await this.#auth.session();
      user = session?.authenticated ? session.user ?? null : null;
    } catch (error) {
      console.warn('[auth] could not restore the session', error);
    }
    this.#apply(user, { ready: true, announce: true });
    this.#markReady();
  }

  /**
   * Record a successful sign-in or sign-up.
   * @param {object} user UserOut
   * @param {{created?: boolean}} [options] created: a brand-new account
   */
  signedIn(user, { created = false } = {}) {
    this.#apply(user, { announce: true });
    if (created) this.#events.emit(APP_EVENTS.AUTH_ACCOUNT_CREATED, { user });
  }

  /** Replace the stored profile after an edit (same identity). */
  updated(user) {
    this.#apply(user, { announce: false });
  }

  /** Sign out on the server, then locally even if the request failed. */
  async signOut() {
    try {
      await this.#auth.signOut();
    } catch (error) {
      console.warn('[auth] sign-out request failed; clearing the local session anyway', error);
    } finally {
      this.cleared();
    }
  }

  /** Forget the user locally (session expired, account deleted). Safe to repeat. */
  cleared() {
    this.#apply(null, { announce: true });
  }

  #apply(user, { ready, announce }) {
    const previous = this.user;
    this.#store.set({ user, ...(ready ? { ready: true } : {}) });
    const changed = (previous?.id ?? null) !== (user?.id ?? null);
    if (announce && (changed || ready)) this.#events.emit(APP_EVENTS.AUTH_CHANGED, { user });
  }
}
