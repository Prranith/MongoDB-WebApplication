/**
 * The student's join form for one room: name, roll number, branch, section.
 * The last details used on this account are filled in; joining again with
 * the same details resumes the attempt.
 */
import { html, on, raw, render } from '../../../../core/dom.js';
import { formatRoomId } from '../../../../contracts/room-ids.js';
import { joinErrorMessage, validateJoin } from '../../model/join.js';
import { statusChip, withBusy } from '../shared/ui.js';

/** attrs: trusted constant attribute markup. */
const field = (name, label, value, { hint = '', attrs = '', mono = false } = {}) => html`
  <label class="field">
    <span class="field-label">${label}</span>
    <input class="input${mono ? ' mono' : ''}" name="${name}" value="${value}" ${raw(attrs)} aria-describedby="exam-join-${name}-error">
    ${hint ? html`<span class="field-hint">${hint}</span>` : ''}
    <span class="field-error" id="exam-join-${name}-error" data-exam-field-error="${name}" hidden></span>
  </label>`;

/** The form, prefilled with the details this account last joined with (else its name). */
const joinMarkup = ({ exam, roomId, saved, user }) => html`
    <section class="exam-page exam-narrow">
      <a class="exam-back" href="/exams">← Exam portal</a>
      <form class="card exam-card exam-join" novalidate>
        <div class="exam-join-head">
          <h1 class="exam-page-title">${exam?.title || 'Join exam'}</h1>
          <div class="muted">Room <span class="mono">${exam?.displayRoomId || formatRoomId(roomId)}</span> ${exam ? statusChip(exam.status) : ''}</div>
        </div>
        ${exam?.locked ? html`<p class="exam-warning-text">Joining is locked by the mentor. Only students who already joined can continue.</p>` : ''}
        ${field('name', 'Full name', saved.name ?? user?.name ?? '', { attrs: 'autocomplete="name" maxlength="60" required' })}
        ${field('rollNo', 'Roll number', saved.rollNo ?? '', { attrs: 'autocomplete="off" maxlength="20" required', mono: true, hint: 'Letters, digits or hyphens, e.g. 21CS1042' })}
        <div class="exam-q-row">
          ${field('branch', 'Branch', saved.branch ?? '', { attrs: 'maxlength="60" required' })}
          ${field('section', 'Section', saved.section ?? 'A', { attrs: 'maxlength="10"' })}
        </div>
        <p class="field-error" data-exam-error hidden></p>
        <button class="btn btn-primary btn-block btn-lg" type="submit">Join exam</button>
        <p class="field-hint">Use your real details: your mentor sees them with your answers.</p>
      </form>
    </section>`;

/** Field errors next to their inputs (aria-invalid) and one general message. */
function showErrors(form, errors, message = '') {
  for (const slot of form.querySelectorAll('[data-exam-field-error]')) {
    const text = errors[slot.dataset.examFieldError] ?? '';
    slot.textContent = text;
    slot.hidden = !text;
    form.elements[slot.dataset.examFieldError]?.setAttribute('aria-invalid', text ? 'true' : 'false');
  }
  const general = form.querySelector('[data-exam-error]');
  general.textContent = message;
  general.hidden = !message;
}

/**
 * @param {import('../../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 * @param {{roomId: string, exam: object|null, onJoined: () => void}} options  exam: the guest view, if it loaded
 */
export function mountJoin(app, host, signal, { roomId, exam, onJoined }) {
  const user = app.user();
  render(host, joinMarkup({ exam, roomId, saved: app.access.savedProfile(user?.id), user }));
  const form = host.querySelector('form');

  const off = on(host, 'submit', 'form', (event) => {
    event.preventDefault();
    const { profile, errors } = validateJoin(Object.fromEntries(new FormData(form)));
    showErrors(form, errors);
    if (Object.keys(errors).length) return form.querySelector('[aria-invalid="true"]')?.focus();
    withBusy(form.querySelector('[type="submit"]'), async () => {
      try {
        const result = await app.access.join(roomId, profile, { userId: user?.id, title: exam?.title ?? '' });
        if (!signal.aborted) onJoined(result);
      } catch (error) {
        showErrors(form, {}, joinErrorMessage(error));
      }
    }, 'Joining…');
  });
  form.elements.name.focus();
  return off;
}
