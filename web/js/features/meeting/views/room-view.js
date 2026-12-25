/**
 * /meetings/:id — the meeting's own page. Passive View of the RoomPresenter
 * (MVP): it renders the screen the presenter picks and reports clicks.
 */
import { html, on } from '../../../core/dom.js';
import { RoomPresenter } from '../controller/room-presenter.js';
import { displayRoomId, normalizeRoomId } from '../model/room-id.js';
import { toastNotifier } from './notifier.js';

const inCallMarkup = (s) => html`
  <span class="meeting-room-live" aria-hidden="true"></span>
  <h1 class="meeting-page-title">${s.title}</h1>
  <p class="meeting-page-sub mono">${s.display}</p>
  <p class="muted">${s.phase === 'joining' ? 'Joining the meeting…' : 'The call keeps running while you use CodeLeaf. Minimize it from the call window.'}</p>
  <div class="meeting-form-actions">
    <button type="button" class="btn btn-primary" data-action="restore">Open the call</button>
    <a class="btn btn-secondary" href="/workspace">Go to the workspace</a>
  </div>`;

const otherCallMarkup = (s, roomId) => html`
  <h1 class="meeting-page-title">You're in another meeting</h1>
  <p class="muted">Leave <b>${s.title}</b> (${s.display}) before joining ${displayRoomId(roomId)}.</p>
  <div class="meeting-form-actions">
    <button type="button" class="btn btn-secondary" data-action="restore">Return to it</button>
    <button type="button" class="btn btn-primary" data-action="switch">Leave it and join this one</button>
  </div>`;

const checkingMarkup = (roomId) => html`<h1 class="meeting-page-title">Join meeting</h1><p class="meeting-page-sub mono">${displayRoomId(roomId)}</p>
  <div class="meeting-prejoin-status muted"><span class="spinner"></span> Checking the meeting…</div>`;

const prejoinMarkup = ({ title, count, error, joining }, roomId) => html`
  <form class="meeting-form card" novalidate>
    <h1 class="meeting-form-title">${title}</h1>
    <p class="meeting-form-sub mono">${displayRoomId(roomId)} · ${count === 0 ? 'nobody here yet' : `${count} in the meeting`}</p>
    <label class="field"><span class="field-label">Your name</span>
      <input class="input" name="name" maxlength="60" autocomplete="name" required/></label>
    <p class="field-error meeting-form-error" role="alert" ${error ? '' : 'hidden'}>${error}</p>
    <p class="field-hint">Your browser will ask to use your camera and microphone.</p>
    <div class="meeting-form-actions">
      <a class="btn btn-secondary" href="/meetings">Cancel</a>
      <button type="submit" class="btn btn-primary" ${joining ? 'disabled' : ''}>${joining ? 'Joining…' : 'Join now'}</button>
    </div>
  </form>`;

const endedMarkup = (roomId) => html`
  <h1 class="meeting-page-title">This meeting has ended or does not exist</h1>
  <p class="muted">Check the meeting ID ${displayRoomId(roomId)} with the host.</p>
  <div class="meeting-form-actions">
    <a class="btn btn-secondary" href="/meetings/join">Join another</a>
    <a class="btn btn-primary" href="/meetings/new">Create a meeting</a>
  </div>`;

const signInMarkup = (roomId) => html`
  <h1 class="meeting-page-title">Sign in to join</h1>
  <p class="meeting-page-sub mono">${displayRoomId(roomId)}</p>
  <p class="muted">Meetings need a CodeLeaf account.</p>
  <div class="meeting-form-actions"><button type="button" class="btn btn-primary" data-action="sign-in">Sign in</button></div>`;

/** The view port for the RoomPresenter. */
function roomView(host, roomId) {
  const page = (body) => { host.innerHTML = html`<div class="meeting-page meeting-room-page">${body}</div>`; };
  return {
    showInCall: (state) => page(inCallMarkup(state)),
    showOtherCall: (state) => page(otherCallMarkup(state, roomId)),
    showChecking: () => page(checkingMarkup(roomId)),
    showEnded: () => page(endedMarkup(roomId)),
    showSignIn: () => page(signInMarkup(roomId)),
    showPrejoin(model) {
      page(prejoinMarkup(model, roomId));
      const field = host.querySelector('input[name="name"]');
      field.value = model.name;
      if (model.error) field.setAttribute('aria-invalid', 'true');
      field.focus();
    },
  };
}

/**
 * @param {HTMLElement} host
 * @param {object} deps
 * @param {import('../controller/meeting-service.js').MeetingService} deps.calls
 * @param {import('../services/meeting-directory.js').MeetingDirectory} deps.rooms
 * @param {import('../../../core/store.js').Store} deps.session  ctx.session
 * @param {(reason: string, then: () => void) => void} deps.requireSignIn
 * @param {string} rawId the :id route parameter
 * @returns {() => void} cleanup
 */
export function renderRoomView(host, { calls, rooms, session, requireSignIn }, rawId) {
  const roomId = normalizeRoomId(rawId);
  const presenter = new RoomPresenter({ roomId, calls, rooms, session, requireSignIn, notify: toastNotifier, view: roomView(host, roomId) });

  const offs = [
    on(host, 'click', '[data-action="restore"]', () => presenter.restore()),
    on(host, 'click', '[data-action="sign-in"]', () => presenter.signIn()),
    on(host, 'click', '[data-action="switch"]', () => presenter.switchCall()),
    on(host, 'submit', 'form', (event) => {
      event.preventDefault();
      presenter.submit(event.target.elements.name.value);
    }),
    calls.changes.on('changed', () => presenter.changed()),
    session.watch(['user'], () => presenter.changed()),
  ];
  presenter.start();

  return () => {
    presenter.dispose();
    offs.forEach((off) => off());
  };
}
