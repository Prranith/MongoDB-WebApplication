/**
 * Presenter (MVP) for /meetings/new: reserve a shareable meeting ID, keep the
 * form draft, create the room and hand over to the room page, which joins at
 * once. DOM-free; the view is passive.
 *
 * View port: values() → {name, title}, fill({name, title}), fillNameIfEmpty(name),
 * showRoom(value, hint), setPending(boolean), creating(boolean), focusFirst().
 */
import { cleanName } from '../model/format.js';

export const CREATE_HINTS = Object.freeze({
  signedOut: ['Assigned when you sign in', '// Sign in to reserve a meeting ID'],
  reserving: ['Reserving…', '// Looking for a free meeting ID'],
  reserved: '// Reserved for you for 30 minutes',
  limited: ['Assigned on create', '// Too many attempts; an ID is assigned when you create'],
  failed: ['Assigned on create', '// A unique ID is assigned when the meeting is created'],
});

export class CreateMeetingPresenter {
  #rooms;
  #calls;
  #session;
  #requireSignIn;
  #navigate;
  #drafts;
  #notify;
  #view;
  #reservation = null;
  #reserveSeq = 0;
  #disposed = false;

  /**
   * @param {object} deps
   * @param {Pick<import('../services/meeting-directory.js').MeetingDirectory, 'reserve'|'create'>} deps.rooms
   * @param {Pick<import('./meeting-service.js').MeetingService, 'setIntent'>} deps.calls
   * @param {{get: (key: string) => any}} deps.session  ctx.session
   * @param {(reason: string, then: () => void) => void} deps.requireSignIn
   * @param {(path: string) => void} deps.navigate
   * @param {{load: () => object, save: (draft: object) => void, clear: () => void}} deps.drafts
   * @param {{failure: (error: unknown, fallback: string) => void}} deps.notify
   * @param {object} deps.view
   */
  constructor({ rooms, calls, session, requireSignIn, navigate, drafts, notify, view }) {
    this.#rooms = rooms;
    this.#calls = calls;
    this.#session = session;
    this.#requireSignIn = requireSignIn;
    this.#navigate = navigate;
    this.#drafts = drafts;
    this.#notify = notify;
    this.#view = view;
  }

  get #user() {
    return this.#session.get('user');
  }

  /** The reservation in use, if any. */
  get reservation() {
    return this.#reservation;
  }

  start() {
    const draft = this.#drafts.load();
    this.#view.fill({ name: draft.name || this.#user?.name || '', title: draft.title || '' });
    this.reserve();
    this.#view.focusFirst();
  }

  /** Reserve a (new) meeting ID; answers to older requests are ignored. */
  async reserve() {
    const seq = ++this.#reserveSeq;
    this.#reservation = null;
    if (!this.#user) {
      this.#view.showRoom(...CREATE_HINTS.signedOut);
      return;
    }
    this.#view.showRoom(...CREATE_HINTS.reserving);
    this.#view.setPending(true);
    const stale = () => this.#disposed || seq !== this.#reserveSeq;
    try {
      const result = await this.#rooms.reserve();
      if (stale()) return;
      this.#reservation = result;
      this.#view.showRoom(result.display, CREATE_HINTS.reserved);
    } catch (error) {
      if (stale()) return;
      this.#view.showRoom(...(error?.status === 429 ? CREATE_HINTS.limited : CREATE_HINTS.failed));
    } finally {
      if (seq === this.#reserveSeq) this.#view.setPending(false);
    }
  }

  /** Create the meeting (asking to sign in first), then open its page. */
  async create() {
    if (!this.#user) {
      this.#requireSignIn('Sign in to create a meeting.', () => this.create());
      return;
    }
    const { name, title } = this.#view.values();
    const displayName = cleanName(name) || this.#user?.name || 'Participant';
    this.#view.creating(true);
    try {
      const reservation = this.#reservation;
      const meeting = await this.#rooms.create({ title: cleanName(title, 120), roomId: reservation?.roomId, reservationToken: reservation?.token });
      this.#drafts.clear();
      this.#calls.setIntent(meeting.roomId, displayName);
      this.#navigate(`/meetings/${encodeURIComponent(meeting.roomId)}`);
    } catch (error) {
      this.#notify.failure(error, 'Could not create the meeting');
      if (!this.#disposed) this.#view.creating(false);
    }
  }

  /** The form was edited: keep the draft for this tab. */
  edited() {
    this.#drafts.save(this.#view.values());
  }

  /** Signed in or out: reserve if we have no ID yet, and offer the account name. */
  sessionChanged() {
    if (!this.#reservation) this.reserve();
    this.#view.fillNameIfEmpty(this.#user?.name ?? '');
  }

  dispose() {
    this.#disposed = true;
  }
}
