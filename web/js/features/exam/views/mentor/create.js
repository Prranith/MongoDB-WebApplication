/**
 * /exams/new — create an exam (view of CreateExam, presenters/create-exam.js):
 * title, a reserved room number with its invite link, the rules, an optional
 * start time and an optional paper file to import. The view renders the form,
 * repaints the room card and paper line from the presenter's Store, and reads
 * the form; on success the presenter opens the exam console.
 */
import { html, on, render } from '../../../../core/dom.js';
import { formatRoomId, inviteUrl } from '../../../../contracts/room-ids.js';
import { copyText } from '../../../../ui/clipboard.js';
import { pickFiles } from '../../../../ui/files.js';
import { toast } from '../../../../ui/toast.js';
import { CreateExam, createRequest } from '../../presenters/create-exam.js';
import { importPaper } from '../../services/paper-transfer.js';
import { browserUi } from '../shared/ui-port.js';
import { formValues, setFormError, withBusy } from '../shared/ui.js';
import { bindScheduleFields, readSchedule, scheduleFields } from './schedule-fields.js';
import { bindSettingsFields, settingsFields } from './settings-form.js';

function roomCard(reservation, failed) {
  if (!reservation) {
    return html`<div class="exam-room-card muted">${failed
      ? 'A room number is assigned when you create the exam.'
      : 'Reserving a room number…'}</div>`;
  }
  const link = inviteUrl(reservation.roomId);
  return html`
    <div class="exam-room-card">
      <div class="exam-room-card-row">
        <span class="field-label">Room number</span>
        <span class="exam-room-number mono">${reservation.display || formatRoomId(reservation.roomId)}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-exam-action="copy-room">Copy</button>
        <button type="button" class="btn btn-ghost btn-sm" data-exam-action="new-room" title="Reserve a different number">New number</button>
      </div>
      <div class="exam-room-card-row">
        <span class="field-label">Invite link</span>
        <span class="mono exam-invite-link">${link}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-exam-action="copy-link">Copy</button>
      </div>
    </div>`;
}

const createForm = () => html`
  <section class="exam-page exam-narrow">
    <a class="exam-back" href="/exams">← Exam portal</a>
    <form class="card exam-card exam-create" data-exam-form="create" novalidate>
      <h1 class="exam-page-title">Create an exam</h1>
      <label class="field">
        <span class="field-label">Title</span>
        <input class="input" name="title" maxlength="120" required placeholder="e.g. DBMS mid-term" autofocus>
      </label>
      <div data-exam-slot="room"></div>
      ${settingsFields({})}
      ${scheduleFields(null)}
      <fieldset class="exam-import">
        <legend class="exam-legend">Paper</legend>
        <p class="field-hint">Start empty and add questions in the console, or import a paper file exported from another exam.</p>
        <div class="exam-import-row">
          <button type="button" class="btn btn-secondary btn-sm" data-exam-action="pick-paper">Import paper file…</button>
          <span class="muted exam-small" data-exam-slot="paper"></span>
        </div>
      </fieldset>
      <p class="field-error" data-exam-error hidden></p>
      <div class="exam-form-actions">
        <a class="btn btn-ghost" href="/exams">Cancel</a>
        <button class="btn btn-primary" type="submit">Create exam</button>
      </div>
    </form>
  </section>`;

/** Validate the form and create the exam. */
async function submit(presenter, form, button) {
  setFormError(form, '');
  const { request, error } = createRequest(formValues(form), readSchedule(form), presenter.reservation);
  if (error) return setFormError(form, error);
  return withBusy(button, async () => {
    const result = await presenter.create(request, { onStep: (text) => { button.textContent = text; } });
    if (result.error) setFormError(form, result.error);
  }, 'Creating…');
}

/** Clicks on the paper picker and the room card's buttons. */
function bindCreateActions(host, presenter, signal, form) {
  const copy = async (text, message) => {
    if (presenter.reservation && await copyText(text())) toast(message, { kind: 'success' });
  };
  return [
    on(host, 'click', '[data-exam-action="pick-paper"]', async () => {
      const [file] = await pickFiles({ accept: '.json,application/json' });
      if (!file || signal.aborted) return;
      const paper = await presenter.loadPaper(file);
      if (paper && !form.elements.title.value.trim() && paper.title) form.elements.title.value = paper.title;
    }),
    on(host, 'click', '[data-exam-action="new-room"]', () => presenter.reserve()),
    on(host, 'click', '[data-exam-action="copy-room"]', () => copy(() => presenter.reservation.roomId, 'Room number copied')),
    on(host, 'click', '[data-exam-action="copy-link"]', () => copy(() => inviteUrl(presenter.reservation.roomId), 'Invite link copied')),
  ];
}

/**
 * Mount the create form.
 * @param {import('../../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 */
export function mountCreate(app, host, signal) {
  const presenter = new CreateExam({
    roomIds: app.roomIds, exams: app.exams, rooms: app.rooms, user: app.user, navigate: app.navigate,
    importPaper: (roomId, paper, options) => importPaper(app, roomId, paper, options),
    ui: browserUi, isAborted: () => signal.aborted,
  });
  render(host, createForm());
  const form = host.querySelector('[data-exam-form="create"]');
  const roomSlot = host.querySelector('[data-exam-slot="room"]');
  const paperSlot = host.querySelector('[data-exam-slot="paper"]');
  const paintRoom = ({ reservation, reserveFailed }) => { roomSlot.innerHTML = roomCard(reservation, reserveFailed); };

  const offs = [
    presenter.state.watch(['reservation', 'reserveFailed'], paintRoom),
    presenter.state.watch('paperText', ({ paperText }) => { paperSlot.textContent = paperText; }),
    bindSettingsFields(form),
    bindScheduleFields(form),
    on(host, 'submit', '[data-exam-form="create"]', (event) => {
      event.preventDefault();
      submit(presenter, form, form.querySelector('button[type="submit"]'));
    }),
    ...bindCreateActions(host, presenter, signal, form),
  ];
  paintRoom(presenter.state.state);
  presenter.reserve();
  form.elements.title.focus();
  return () => offs.forEach((off) => off());
}
