/**
 * Presenter (MVP) for /meetings/:id, the meeting's own page. The call itself
 * lives in the dock; this page decides what to show (invalid or ended room,
 * sign-in prompt, pre-join form, "you're in another meeting", or "the call is
 * running") and joins: at once when coming from the create/join forms,
 * otherwise after the pre-join check. DOM-free; the view is passive.
 *
 * View port: showEnded(), showSignIn(), showChecking(),
 * showPrejoin({title, count, error, joining, name}), showInCall(state), showOtherCall(state).
 */
import { cleanName } from '../model/format.js';
import { isValidRoomId } from '../model/room-id.js';

const SIGN_IN_REASON = 'Sign in to join the meeting.';

export class RoomPresenter {
  #roomId;
  #calls;
  #rooms;
  #session;
  #requireSignIn;
  #notify;
  #view;
  #disposed = false;
  #error = '';
  #name = '';
  #joining = false;

  /**
   * @param {object} deps
   * @param {string} deps.roomId  normalised room id
   * @param {Pick<import('./meeting-service.js').MeetingService, 'current'|'isIn'|'join'|'restore'|'takeIntent'>} deps.calls
   * @param {Pick<import('../services/meeting-directory.js').MeetingDirectory, 'status'>} deps.rooms
   * @param {{get: (key: string) => any}} deps.session  ctx.session
   * @param {(reason: string, then: () => void) => void} deps.requireSignIn
   * @param {{failure: (error: unknown, fallback?: string) => void}} deps.notify
   * @param {object} deps.view
   */
  constructor({ roomId, calls, rooms, session, requireSignIn, notify, view }) {
    this.#roomId = roomId;
    this.#calls = calls;
    this.#rooms = rooms;
    this.#session = session;
    this.#requireSignIn = requireSignIn;
    this.#notify = notify;
    this.#view = view;
  }

  get joining() {
    return this.#joining;
  }

  get #user() {
    return this.#session.get('user');
  }

  /** Join straight away when the forms asked for it, otherwise show the right screen. */
  start() {
    const intent = this.#calls.takeIntent(this.#roomId);
    if (intent && !this.#calls.current && isValidRoomId(this.#roomId)) this.join(intent.name);
    else this.render();
    if (this.#calls.isIn(this.#roomId)) this.#calls.restore();
  }

  /** Show the screen for the current situation. */
  render() {
    if (this.#disposed) return;
    const current = this.#calls.current;
    if (!isValidRoomId(this.#roomId)) this.#view.showEnded();
    else if (this.#calls.isIn(this.#roomId)) this.#view.showInCall(current.store.state);
    else if (current) this.#view.showOtherCall(current.store.state);
    else if (!this.#user) this.#view.showSignIn();
    else this.#prejoin();
  }

  /** Join with a display name (asking to sign in first). */
  async join(displayName) {
    if (!this.#user) {
      this.#requireSignIn(SIGN_IN_REASON, () => this.join(displayName));
      return;
    }
    this.#joining = true;
    this.#error = '';
    const pending = this.#calls.join({ roomId: this.#roomId, name: cleanName(displayName) || this.#user?.name || 'Participant' });
    this.render();
    try {
      await pending;
    } catch (failure) {
      this.#error = failure?.message || 'Could not join the meeting';
      if (!failure?.status) this.#notify.failure(failure);
      this.#name = displayName;
    } finally {
      this.#joining = false;
      if (!this.#disposed) this.render();
    }
  }

  /** The pre-join form was submitted. */
  submit(displayName) {
    if (!this.#joining) this.join(displayName);
  }

  /** "Sign in" on the sign-in screen. */
  signIn() {
    this.#requireSignIn(SIGN_IN_REASON, () => this.render());
  }

  /** Reopen the call window. */
  restore() {
    this.#calls.restore();
  }

  /** Leave the other meeting and join this one. */
  async switchCall() {
    await this.#calls.current?.leave();
    this.join(this.#user?.name ?? '');
  }

  /** The call or the session changed; ignored while joining (join repaints when done). */
  changed() {
    if (!this.#joining) this.render();
  }

  dispose() {
    this.#disposed = true;
  }

  async #prejoin() {
    this.#view.showChecking();
    let status = null;
    try {
      status = await this.#rooms.status(this.#roomId);
    } catch (failure) {
      if (this.#disposed) return;
      if (failure?.status === 404) { this.#view.showEnded(); return; }
      this.#error ||= failure?.message;
    }
    if (this.#disposed || this.#calls.current) return;
    this.#view.showPrejoin({
      title: status?.title || 'Join meeting',
      count: status?.participantCount ?? 0,
      error: this.#error,
      joining: this.#joining,
      name: this.#name || this.#user?.name || '',
    });
  }
}
