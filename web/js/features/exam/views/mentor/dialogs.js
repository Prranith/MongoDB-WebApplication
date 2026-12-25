/** Mentor dialogs: rules (settings), start time (schedule) and e-mails. Views only; calls go through ExamApp services. */
import { html, on } from '../../../../core/dom.js';
import { toast, toastError } from '../../../../ui/toast.js';
import { mailActions } from '../../model/mail.js';
import { lockedFieldsMessage, settingsPatch } from '../../model/settings.js';
import { formatWhen } from '../../model/time.js';
import { openModal } from '../shared/modal.js';
import { formValues, loading, setFormError, withBusy } from '../shared/ui.js';
import { bindScheduleFields, readSchedule, scheduleFields } from './schedule-fields.js';
import { bindSettingsFields, settingsFields } from './settings-form.js';

const formBody = (fields, submitLabel, extra = '') => html`
  <form class="exam-dialog-form" novalidate>
    ${fields}
    <p class="field-error" data-exam-error hidden></p>
    <div class="dialog-actions">
      ${extra}
      <button type="button" class="btn btn-secondary" data-exam-modal-close>Cancel</button>
      <button type="submit" class="btn btn-primary">${submitLabel}</button>
    </div>
  </form>`;

/**
 * Edit the rules. Resolves with the new settings, or null.
 * @param {import('../../app.js').ExamApp} app
 * @param {object} exam
 */
export function openSettingsDialog(app, exam) {
  const live = exam.status === 'live';
  return openModal({
    title: 'Exam rules',
    body: formBody(settingsFields(exam.settings, { live }), 'Save rules'),
    onMount(root, close) {
      const form = root.querySelector('form');
      const offs = [
        bindSettingsFields(form),
        on(root, 'submit', 'form', (event) => {
          event.preventDefault();
          const { patch, error } = settingsPatch(formValues(form), { live });
          if (error) return setFormError(form, error);
          withBusy(form.querySelector('[type="submit"]'), async () => {
            try {
              const settings = await app.configuration.saveRules(exam.roomId, patch);
              toast('Rules saved.', { kind: 'success' });
              close(settings);
            } catch (failure) {
              setFormError(form, lockedFieldsMessage(failure) || failure?.message);
            }
          }, 'Saving…');
        }),
      ];
      return () => offs.forEach((off) => off());
    },
  }).closed;
}

/**
 * Set, move or clear the start time. Resolves true when changed.
 * @param {import('../../app.js').ExamApp} app
 * @param {object} exam
 */
export function openScheduleDialog(app, exam) {
  const note = exam.schedule?.confirmed
    ? html`<p class="field-hint">Changing the time withdraws the confirmation; confirm again afterwards.</p>` : '';
  return openModal({
    title: 'Start time',
    body: formBody(html`${scheduleFields(exam.schedule)}${note}`, 'Save'),
    onMount(root, close) {
      const form = root.querySelector('form');
      const offs = [
        bindScheduleFields(form),
        on(root, 'submit', 'form', (event) => {
          event.preventDefault();
          const { startAt, error } = readSchedule(form);
          if (error) return setFormError(form, error);
          withBusy(form.querySelector('[type="submit"]'), async () => {
            try {
              await app.configuration.setStartTime(exam.roomId, startAt);
              toast(startAt ? `Scheduled for ${formatWhen(new Date(startAt).toISOString())}. Confirm it when the paper is ready.` : 'Schedule cleared: start the exam yourself.', { kind: 'success' });
              close(true);
            } catch (failure) {
              setFormError(form, failure?.message || 'Could not save the start time.');
            }
          }, 'Saving…');
        }),
      ];
      return () => offs.forEach((off) => off());
    },
  }).closed;
}

const KINDS = [
  ['scheduled', 'Schedule confirmed'],
  ['started', 'Exam started'],
  ['details', 'Exam details (on request)'],
  ['results', 'Results (sent when the exam ends)'],
];

function deliveryRows(status) {
  return html`<table class="table exam-mail-table"><tbody>${KINDS.map(([kind, label]) => {
    const record = status?.[kind];
    const state = record ? record.state : 'not sent';
    const tone = state === 'sent' ? 'done' : state === 'failed' ? 'ended' : 'waiting';
    return html`<tr><td>${label}</td><td><span class="exam-chip exam-chip-${tone}">${state}</span></td>
      <td class="muted exam-small">${record?.sentAt ? formatWhen(record.sentAt) : ''}${record?.error ? ` · ${record.error}` : ''}</td></tr>`;
  })}</tbody></table>`;
}

/**
 * E-mail delivery status plus the manual actions: "e-mail me the exam details"
 * (until the exam ends) and "e-mail the results again" (once it ended). The
 * exam service publishes the request; the notification service sends it
 * (both through app.mail, services/exam-mail.js).
 */
export function openMailDialog(app, exam) {
  const can = mailActions(exam);
  openModal({
    title: 'E-mails',
    body: html`<p class="muted">CodeLeaf e-mails you when the schedule is confirmed, when the exam starts, and the results when it ends. You can ask for an e-mail again here.</p>
      <div data-exam-mail>${loading()}</div>
      <div class="dialog-actions">
        ${can.details ? html`<button type="button" class="btn btn-secondary" data-exam-mail-send="details">E-mail me the exam details</button>` : ''}
        ${can.results ? html`<button type="button" class="btn btn-secondary" data-exam-mail-send="results">E-mail me the results again</button>` : ''}
      </div>`,
    onMount(root) {
      const slot = root.querySelector('[data-exam-mail]');
      let alive = true;
      const load = async () => {
        try {
          const status = await app.mail.status(exam.roomId);
          if (alive) slot.innerHTML = deliveryRows(status);
          return status;
        } catch (error) {
          if (alive) slot.innerHTML = html`<p class="exam-error-text">${error?.message || 'Could not load the e-mail status.'}</p>`;
          return null;
        }
      };
      const off = on(root, 'click', '[data-exam-mail-send]', (event, button) => withBusy(button, async () => {
        const kind = button.dataset.examMailSend;
        try {
          const outcome = await app.mail.request(exam, kind, { readStatus: load });
          if (outcome.tone === 'error') toast(outcome.message, { kind: 'error', timeout: 8000 });
          else toast(outcome.message, { kind: outcome.tone });
        } catch (error) {
          toastError(error);
        }
      }, 'Sending…'));
      load();
      return () => { alive = false; off(); };
    },
  });
}
