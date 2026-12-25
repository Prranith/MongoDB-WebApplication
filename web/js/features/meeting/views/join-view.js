/**
 * /meetings/join — join by meeting ID (or a pasted invite link).
 * Passive View of the JoinMeetingPresenter (MVP).
 */
import { html } from '../../../core/dom.js';
import { JoinMeetingPresenter } from '../controller/join-presenter.js';

const PAGE = html`
    <div class="meeting-page">
      <a class="meeting-back" href="/meetings">← Meetings</a>
      <form class="meeting-form card" novalidate>
        <h1 class="meeting-form-title">Join a video call</h1>
        <p class="meeting-form-sub">// Enter the meeting ID shared by the host</p>
        <label class="field"><span class="field-label">Your name</span>
          <input class="input" name="name" maxlength="60" autocomplete="name" placeholder="e.g. Alex (Developer)"/></label>
        <label class="field"><span class="field-label">Meeting ID</span>
          <input class="input mono" name="room" inputmode="numeric" autocomplete="off" placeholder="e.g. 123 4567 8901" maxlength="200"/></label>
        <p class="field-error meeting-form-error" role="alert" hidden></p>
        <div class="meeting-form-actions">
          <a class="btn btn-secondary" href="/meetings">Cancel</a>
          <button type="submit" class="btn btn-primary">Join meeting</button>
        </div>
      </form>
    </div>`;

/** The view port for the JoinMeetingPresenter. */
function joinView(host) {
  const form = host.querySelector('form');
  const fields = { name: form.elements.name, room: form.elements.room };
  const error = host.querySelector('.meeting-form-error');
  return {
    form,
    fields,
    error,
    fill({ name, room }) {
      fields.name.value = name;
      fields.room.value = room;
    },
    fail(message, field) {
      error.textContent = message;
      error.hidden = false;
      fields[field].setAttribute('aria-invalid', 'true');
      fields[field].focus();
    },
    focus: (field) => fields[field].focus(),
  };
}

/**
 * @param {HTMLElement} host
 * @param {object} deps
 * @param {import('../controller/meeting-service.js').MeetingService} deps.calls
 * @param {import('../../../core/store.js').Store} deps.session  ctx.session
 * @param {(path: string) => void} deps.navigate
 * @param {() => string} deps.lastRoom  the last room joined, or ''
 * @param {{room?: string}} query
 * @returns {() => void} cleanup
 */
export function renderJoinView(host, { calls, session, navigate, lastRoom }, query) {
  host.innerHTML = PAGE;
  const view = joinView(host);
  const presenter = new JoinMeetingPresenter({ calls, session, navigate, lastRoom, view });
  const { form, fields, error } = view;

  const onInput = (event) => {
    error.hidden = true;
    event.target.removeAttribute('aria-invalid');
    if (event.target !== fields.room) return;
    const formatted = presenter.formatRoom(fields.room.value);
    if (formatted !== fields.room.value) fields.room.value = formatted;
  };
  const onSubmit = (event) => {
    event.preventDefault();
    presenter.submit({ name: fields.name.value, room: fields.room.value });
  };
  form.addEventListener('input', onInput);
  form.addEventListener('submit', onSubmit);
  presenter.start(query);
  return () => {
    form.removeEventListener('input', onInput);
    form.removeEventListener('submit', onSubmit);
  };
}
