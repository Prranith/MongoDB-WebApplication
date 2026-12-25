/**
 * /meetings/new — create a meeting: your name, a title, and a meeting ID
 * reserved for you on the server (shareable before the meeting starts).
 * Passive View of the CreateMeetingPresenter (MVP).
 */
import { html, on } from '../../../core/dom.js';
import { CreateMeetingPresenter } from '../controller/create-presenter.js';
import { toastNotifier } from './notifier.js';

const SUBMIT_LABEL = 'Create & start meeting';

const PAGE = html`
  <div class="meeting-page">
    <a class="meeting-back" href="/meetings">← Meetings</a>
    <form class="meeting-form card" novalidate>
      <h1 class="meeting-form-title">New meeting room</h1>
      <p class="meeting-form-sub">// Host a video call and share the meeting ID with others</p>
      <label class="field"><span class="field-label">Your name</span>
        <input class="input" name="name" maxlength="60" autocomplete="name" placeholder="e.g. Alex (Developer)" required/></label>
      <label class="field"><span class="field-label">Meeting title</span>
        <input class="input" name="title" maxlength="120" autocomplete="off" placeholder="e.g. Frontend interview"/></label>
      <div class="field"><span class="field-label">Meeting ID</span>
        <div class="meeting-id-row">
          <input class="input mono meeting-id-value" name="room" readonly aria-describedby="meeting-id-hint"/>
          <button type="button" class="btn btn-secondary btn-icon" data-action="reroll" title="Get a different meeting ID">🎲</button>
        </div>
        <span class="field-hint" id="meeting-id-hint"></span>
      </div>
      <div class="meeting-form-actions">
        <a class="btn btn-secondary" href="/meetings">Back</a>
        <button type="submit" class="btn btn-primary" data-rate-limited>Create &amp; start meeting</button>
      </div>
    </form>
  </div>`;

/** The view port for the CreateMeetingPresenter. */
function createView(host) {
  const form = host.querySelector('form');
  const { name, title, room } = form.elements;
  const hint = host.querySelector('#meeting-id-hint');
  const submit = form.querySelector('[type="submit"]');
  return {
    form,
    values: () => ({ name: name.value, title: title.value }),
    fill(values) {
      name.value = values.name;
      title.value = values.title;
    },
    fillNameIfEmpty(value) { if (!name.value) name.value = value; },
    showRoom(value, text) {
      room.value = value;
      hint.textContent = text;
    },
    setPending: (pending) => room.classList.toggle('is-pending', pending),
    creating(busy) {
      submit.disabled = busy;
      submit.textContent = busy ? 'Creating…' : SUBMIT_LABEL;
    },
    focusFirst: () => (name.value ? title : name).focus(),
  };
}

/**
 * @param {HTMLElement} host
 * @param {object} deps
 * @param {import('../controller/meeting-service.js').MeetingService} deps.calls
 * @param {import('../services/meeting-directory.js').MeetingDirectory} deps.rooms
 * @param {import('../../../core/store.js').Store} deps.session  ctx.session
 * @param {(reason: string, then: () => void) => void} deps.requireSignIn
 * @param {(path: string) => void} deps.navigate
 * @param {{load: () => object, save: (draft: object) => void, clear: () => void}} deps.drafts  the form draft store
 * @returns {() => void} cleanup
 */
export function renderCreateView(host, { calls, rooms, session, requireSignIn, navigate, drafts }) {
  host.innerHTML = PAGE;
  const view = createView(host);
  const presenter = new CreateMeetingPresenter({ rooms, calls, session, requireSignIn, navigate, drafts, notify: toastNotifier, view });

  const onSubmit = (event) => { event.preventDefault(); presenter.create(); };
  const onInput = () => presenter.edited();
  view.form.addEventListener('submit', onSubmit);
  view.form.addEventListener('input', onInput);
  const offs = [
    on(view.form, 'click', '[data-action="reroll"]', () => presenter.reserve()),
    session.watch(['user'], () => presenter.sessionChanged()),
  ];
  presenter.start();
  return () => {
    presenter.dispose();
    view.form.removeEventListener('submit', onSubmit);
    view.form.removeEventListener('input', onInput);
    offs.forEach((off) => off());
  };
}
