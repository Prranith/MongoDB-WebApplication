/** Exam rules: defaults, form validation and the rules students read before starting. */

export const DEFAULT_SETTINGS = Object.freeze({
  timed: false, durationMinutes: 60, fullscreenRequired: false, blockCopyPaste: false,
  maxFullscreenExits: 5, maxCopyPasteAttempts: 3, revealHiddenFailures: false,
});

/** Fields that may still change once the exam is live (the server enforces the same). */
export const LIVE_EDITABLE = Object.freeze(['maxFullscreenExits', 'maxCopyPasteAttempts', 'revealHiddenFailures']);

const RANGES = {
  durationMinutes: [1, 300, 'The time limit'],
  maxFullscreenExits: [1, 20, 'Maximum fullscreen exits'],
  maxCopyPasteAttempts: [1, 50, 'Maximum copy & paste attempts'],
};

const whole = (value) => (/^\s*\d+\s*$/.test(String(value)) ? Number(value) : NaN);

/**
 * Turn form values into a settings patch.
 * @param {object} form   values as typed (numbers may be strings)
 * @param {{live?: boolean}} [options]  live: only the live-editable fields are sent
 * @returns {{patch: object|null, error: string}}
 */
export function settingsPatch(form, { live = false } = {}) {
  const patch = {};
  const fields = live ? LIVE_EDITABLE : Object.keys(DEFAULT_SETTINGS);
  for (const name of fields) {
    if (!(name in form)) continue;
    if (RANGES[name]) {
      const [low, high, label] = RANGES[name];
      const value = whole(form[name]);
      if (!Number.isFinite(value) || value < low || value > high) return { patch: null, error: `${label} must be a whole number from ${low} to ${high}.` };
      patch[name] = value;
    } else {
      patch[name] = Boolean(form[name]);
    }
  }
  return { patch, error: '' };
}

/** Readable message for a 422 that names locked fields. */
export function lockedFieldsMessage(error) {
  const fields = error?.details?.fields;
  if (!Array.isArray(fields) || !fields.length) return error?.message ?? '';
  const names = { timed: 'time limit', durationMinutes: 'duration', duration_minutes: 'duration', fullscreenRequired: 'fullscreen',
    fullscreen_required: 'fullscreen', blockCopyPaste: 'copy & paste blocking', block_copy_paste: 'copy & paste blocking' };
  return `${error.message} (${fields.map((f) => names[f] ?? f).join(', ')})`;
}

/** The rules a student reads in the waiting room, as plain sentences. */
export function studentRules(settings) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const rules = [];
  if (s.timed) rules.push(`You have ${s.durationMinutes} minutes, counted from the start time.`);
  if (s.fullscreenRequired) rules.push(`Fullscreen is required. Leaving it or switching tabs is recorded (at most ${s.maxFullscreenExits} times).`);
  if (s.blockCopyPaste) rules.push(`Copy and paste from outside the editor is blocked. Each attempt is recorded (at most ${s.maxCopyPasteAttempts}).`);
  rules.push('Your answers are saved as you work; a reload continues where you left off.');
  rules.push('Use Run to check sample cases, and Submit to have your answer graded.');
  return rules;
}

/** One-line summary: "manual · 60 min · fullscreen ≤5". */
export function settingsSummary(settings, startLabel = 'manual') {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const parts = [startLabel, s.timed ? `${s.durationMinutes} min` : 'untimed'];
  if (s.fullscreenRequired) parts.push(`fullscreen ≤${s.maxFullscreenExits}`);
  if (s.blockCopyPaste) parts.push(`paste ≤${s.maxCopyPasteAttempts}`);
  if (!s.fullscreenRequired && !s.blockCopyPaste) parts.push('proctoring off');
  return parts.join(' · ');
}
