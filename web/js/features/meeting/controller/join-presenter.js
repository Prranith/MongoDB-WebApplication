/**
 * The /meetings/join rules: prefill the form, format the meeting ID as it is
 * typed, validate it, and hand the join over to the meeting page.
 *
 * Presenter (MVP): DOM-free; the view port renders and reports input.
 * View port: fill({name, room}), fail(message, field), focus(field), where
 * field is 'name' | 'room'.
 */
import { cleanName } from '../model/format.js';
import { displayRoomId, formatRoomIdInput, isValidRoomId, roomIdFromText } from '../model/room-id.js';

export const JOIN_ERRORS = Object.freeze({
  missing: 'Enter the meeting ID shared by the host.',
  invalid: 'Enter the 11-digit meeting ID, e.g. 123 4567 8901.',
});

export class JoinMeetingPresenter {
  #calls;
  #session;
  #navigate;
  #lastRoom;
  #view;
  #user = null;

  /**
   * @param {object} deps
   * @param {Pick<import('./meeting-service.js').MeetingService, 'setIntent'>} deps.calls
   * @param {{get: (key: string) => any}} deps.session  ctx.session
   * @param {(path: string) => void} deps.navigate
   * @param {() => string} deps.lastRoom  the last room joined, or ''
   * @param {object} deps.view  the view port (see the module comment)
   */
  constructor({ calls, session, navigate, lastRoom, view }) {
    this.#calls = calls;
    this.#session = session;
    this.#navigate = navigate;
    this.#lastRoom = lastRoom;
    this.#view = view;
  }

  /** Prefill from the signed-in user and the ?room= query (or the last room joined). */
  start(query = {}) {
    this.#user = this.#session.get('user');
    const name = this.#user?.name ?? '';
    const prefill = roomIdFromText(query.room || '') || this.#lastRoom();
    this.#view.fill({ name, room: prefill ? displayRoomId(prefill) : '' });
    this.#view.focus(name ? 'room' : 'name');
  }

  /** The room field as it should read while typing (pasted links are left alone). */
  formatRoom(text) {
    return /[/:]/.test(text) ? text : formatRoomIdInput(text);
  }

  /** Validate and go to the meeting page, which joins at once. */
  submit({ name, room }) {
    const roomId = roomIdFromText(room);
    if (!roomId) { this.#view.fail(JOIN_ERRORS.missing, 'room'); return; }
    if (!isValidRoomId(roomId)) { this.#view.fail(JOIN_ERRORS.invalid, 'room'); return; }
    this.#calls.setIntent(roomId, cleanName(name) || this.#user?.name || '');
    this.#navigate(`/meetings/${encodeURIComponent(roomId)}`);
  }
}
