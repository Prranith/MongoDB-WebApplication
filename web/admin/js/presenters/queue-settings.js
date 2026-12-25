/**
 * Queue-settings form rules (Presenter logic, MVP, no DOM). The view reads
 * the form into plain values and asks for a plan: {error} to show, or an
 * action spec {body, success, confirm} ready for runAction().
 */
import { changedFields, checkInt } from '../forms.js';

/** The editable numeric settings: [key, label, hint]. */
export const QUEUE_FIELDS = [
  ['slots', 'Slots', 'Jobs that may run at once across all instances.'],
  ['leaseSeconds', 'Lease (seconds)', 'How long a worker owns a running job before another may take it over.'],
  ['maxAttempts', 'Max attempts', 'Tries before a job that keeps crashing is marked failed.'],
];

const TURN_OFF = { title: 'Turn the queue off?', body: 'Every run executes immediately with no concurrency limit until it is turned back on.', confirmLabel: 'Turn off', danger: true };
const RESET_ALL = { title: 'Reset every queue setting?', body: 'All values return to the deployment defaults.', confirmLabel: 'Reset' };

/**
 * What "Apply" should send.
 * @param {{limits?: object}} settings the settings on screen
 * @param {{enabled: boolean, slots: number, leaseSeconds: number, maxAttempts: number}} edited
 * @returns {{error: string} | {body: object, success: string, confirm: object|null}}
 */
export function planQueueSubmit(settings, edited) {
  const problems = QUEUE_FIELDS.map(([key, label]) => checkInt(label, edited[key], settings.limits?.[key])).filter(Boolean);
  if (problems.length) return { error: problems.join('. ') };
  const changes = changedFields(settings, edited);
  if (!Object.keys(changes).length) return { error: 'Nothing changed.' };
  return { body: changes, success: 'Queue settings applied', confirm: changes.enabled === false ? TURN_OFF : null };
}

/**
 * What "Use default" (one field) or "Reset all" ('*') should send.
 * @param {string} key a field key or '*'
 * @returns {{body: object, success: string, confirm: object|null}}
 */
export function planQueueReset(key) {
  if (key !== '*') return { body: { [key]: null }, success: 'Back to the default', confirm: null };
  const body = Object.fromEntries([...QUEUE_FIELDS.map(([k]) => k), 'enabled'].map((k) => [k, null]));
  return { body, success: 'All queue settings back to defaults', confirm: RESET_ALL };
}
