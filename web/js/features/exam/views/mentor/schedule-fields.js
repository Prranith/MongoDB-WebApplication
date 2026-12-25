/**
 * The start-time fields: "start it myself" or a date and time in the
 * browser's time zone (the server keeps the zone for the e-mails it sends).
 */
import { html, on } from '../../../../core/dom.js';
import { browserZone } from '../../../../core/time-zone.js';
import { earliestStart, fromLocalInput, toLocalInput } from '../../model/time.js';

/**
 * The fields.
 * @param {{startAt?: string|null}|null} schedule
 */
export function scheduleFields(schedule) {
  const at = schedule?.startAt ? new Date(schedule.startAt) : null;
  const min = earliestStart();
  const value = at && at.getTime() > Date.now() ? at : min;
  const zone = browserZone(value);
  return html`
    <fieldset class="exam-schedule" data-exam-schedule>
      <legend class="exam-legend">Start</legend>
      <label class="checkbox"><input type="radio" name="startMode" value="manual" ${at ? '' : 'checked'}> I'll start it myself</label>
      <label class="checkbox"><input type="radio" name="startMode" value="scheduled" ${at ? 'checked' : ''}> At a set time</label>
      <div class="exam-inline-field" data-exam-schedule-at ${at ? '' : 'hidden'}>
        <input class="input" type="datetime-local" name="startAt" value="${toLocalInput(value)}" min="${toLocalInput(min)}">
        <span class="muted exam-small">${zone.tzLabel}</span>
      </div>
      <p class="field-hint">A scheduled exam opens by itself once you confirm the schedule (after the paper is ready).</p>
    </fieldset>`;
}

/**
 * Read the fields.
 * @returns {{startAt: number|null, error: string}}
 */
export function readSchedule(root) {
  const mode = root.querySelector('input[name="startMode"]:checked')?.value ?? 'manual';
  if (mode === 'manual') return { startAt: null, error: '' };
  const startAt = fromLocalInput(root.querySelector('input[name="startAt"]')?.value);
  if (!Number.isFinite(startAt)) return { startAt: null, error: 'Choose the date and time the exam starts.' };
  if (startAt < Date.now() + 60_000) return { startAt: null, error: 'The start time must be at least a minute from now.' };
  if (startAt > Date.now() + 90 * 24 * 3600_000) return { startAt: null, error: 'The start time must be within 90 days.' };
  return { startAt, error: '' };
}

/** Show the date field only for "at a set time". @returns {() => void} */
export function bindScheduleFields(root) {
  return on(root, 'change', 'input[name="startMode"]', () => {
    const scheduled = root.querySelector('input[name="startMode"]:checked')?.value === 'scheduled';
    const field = root.querySelector('[data-exam-schedule-at]');
    if (field) field.hidden = !scheduled;
  });
}
