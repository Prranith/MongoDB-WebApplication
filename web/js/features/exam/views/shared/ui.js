/** Small view helpers shared by the exam screens. */
import { html } from '../../../../core/dom.js';
import { formatRoomId } from '../../../../contracts/room-ids.js';
import { typeInfo } from '../../model/questions.js';

const STATUS = {
  waiting: ['Waiting', 'waiting'],
  live: ['Live', 'live'],
  ended: ['Ended', 'ended'],
};

/** "Waiting" / "Live" / "Ended" chip. */
export function statusChip(status) {
  const [label, tone] = STATUS[status] ?? [status ?? '', 'waiting'];
  const pulse = tone === 'live' ? html`<span class="exam-pulse" aria-hidden="true"></span>` : '';
  return html`<span class="exam-chip exam-chip-${tone}">${pulse}${label}</span>`;
}

/** The question type chip ("MCQ", "CODING", "QUERY", "SQL"). */
export const typeChip = (type) => html`<span class="exam-qtype exam-qtype-${typeInfo(type).chip}">${typeInfo(type).label}</span>`;

/** The spaced room number in monospace. */
export const roomNumber = (roomId, display) => html`<span class="exam-room-number mono">${display || formatRoomId(roomId)}</span>`;

/** A centred loading block. */
export const loading = (text = 'Loading…') => html`<div class="exam-loading"><span class="spinner" aria-hidden="true"></span><span>${text}</span></div>`;

/** A centred empty or dead-end message; `actions` is html`` markup or ''. */
export const notice = (title, text = '', actions = '') => html`
  <div class="empty-state exam-notice">
    <h2 class="exam-notice-title">${title}</h2>
    ${text ? html`<p class="muted">${text}</p>` : ''}
    ${actions ? html`<div class="exam-notice-actions">${actions}</div>` : ''}
  </div>`;

/**
 * Disable a button while `task` runs, showing `busyLabel`; restores it after.
 * @template T
 * @param {HTMLButtonElement|null} button
 * @param {() => Promise<T>} task
 * @param {string} [busyLabel]
 * @returns {Promise<T>}
 */
export async function withBusy(button, task, busyLabel = '') {
  if (!button) return task();
  if (button.disabled) return undefined;
  const label = button.innerHTML;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  if (busyLabel) button.textContent = busyLabel;
  try {
    return await task();
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (busyLabel) button.innerHTML = label;
    }
  }
}

/** Read a form's named controls into a plain object (checkboxes as booleans). */
export function formValues(form) {
  const values = {};
  for (const control of form.elements) {
    if (!control.name || control.disabled) continue;
    values[control.name] = control.type === 'checkbox' ? control.checked : control.value;
  }
  return values;
}

/** Show or clear an inline error inside a form (`[data-exam-error]`). */
export function setFormError(form, message) {
  const slot = form.querySelector('[data-exam-error]');
  if (!slot) return;
  slot.textContent = message || '';
  slot.hidden = !message;
}

/** True for errors from an aborted request. */
export const isAbort = (error) => error?.name === 'AbortError';
