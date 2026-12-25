/**
 * The scheduled start as each screen shows it. Only a confirmed schedule
 * auto-starts; editing the paper withdraws the confirmation (server rule).
 */

const STARTING_GRACE_MS = 90_000;

const msUntil = (schedule, now) => {
  const at = Date.parse(schedule?.startAt ?? '');
  return Number.isFinite(at) ? at - now : NaN;
};

/**
 * The mentor's main button while waiting.
 * @returns {{action: 'start'|'confirm'|'start-now'|'none', label: string, title: string, disabled?: boolean, tone?: string}|null}
 */
export function startAction({ status, schedule, now }) {
  if (status !== 'waiting') return null;
  const remaining = msUntil(schedule, now);
  if (!Number.isFinite(remaining)) return { action: 'start', label: 'Start exam', title: '' };
  if (remaining > 0 && !schedule.confirmed) {
    return { action: 'confirm', label: 'Confirm schedule', tone: 'confirm',
      title: 'Prepare the paper so the exam opens by itself at the scheduled time' };
  }
  if (remaining > 0) return { action: 'start-now', label: 'Start now', tone: 'secondary', title: 'Start before the scheduled time' };
  if (schedule.confirmed) return { action: 'none', label: 'Starting…', title: '', disabled: true };
  return { action: 'start', label: 'Start exam', title: 'The scheduled time passed without a confirmation: start the exam yourself' };
}

/** Top-bar chip text while waiting with a schedule, or null. */
export function scheduleChip({ status, schedule, now, formatWhen, formatCountdown }) {
  if (status !== 'waiting' || !schedule?.startAt) return null;
  const remaining = msUntil(schedule, now);
  const when = formatWhen(schedule.startAt);
  if (!schedule.confirmed) return { ready: false, text: `${when} · not confirmed`, title: 'Students wait until you confirm the schedule. Click to change the time.' };
  return { ready: true, text: `${when} · ${remaining > 0 ? `in ${formatCountdown(remaining)}` : 'starting…'}`,
    title: 'The exam opens by itself at this time. Click to change it.' };
}

/**
 * The waiting room's state.
 * @param {{schedule: object|null, now: number, startingSince: number|null}} input
 * @returns {{kind: 'idle'|'countdown'|'starting', ms?: number, message: string}}
 */
export function waitState({ schedule, now, startingSince }) {
  if (!schedule?.startAt || !schedule.confirmed) {
    return { kind: 'idle', message: schedule?.startAt
      ? 'The exam has not started yet. The mentor is still preparing it.'
      : 'The exam has not started yet. Waiting for the mentor.' };
  }
  const remaining = msUntil(schedule, now);
  if (remaining > 0) return { kind: 'countdown', ms: remaining, message: 'Stay on this page: the exam opens automatically.' };
  if (startingSince === null || now - startingSince < STARTING_GRACE_MS) return { kind: 'starting', message: 'The exam is starting.' };
  return { kind: 'idle', message: 'Waiting for the mentor to start the exam.' };
}

/**
 * Poll delay for students: 3 s up to 300 students, rising to 15 s at 5000,
 * with ±15% jitter so a class does not poll in step.
 */
export function studentPollDelay(participantCount, random = Math.random) {
  const count = Number(participantCount) || 0;
  const base = count <= 300 ? 3000 : Math.min(15000, 3000 + (count - 300) * 2.5);
  return Math.round(base * (0.85 + random() * 0.3));
}
