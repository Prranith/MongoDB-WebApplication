/** Proctoring rules on the student's side (pure; the DOM wiring lives in services/proctor.js). */

const normalize = (text) => String(text ?? '').replace(/\r/g, '').trim();

/**
 * Decides whether a paste is allowed and whether it counts as a new attempt.
 * Text copied from the exam's own editor may be pasted back; anything else is
 * blocked. One gesture is one attempt: repeats within `windowMs` are blocked
 * but not reported again.
 */
export class PasteGuard {
  #internal = '';
  #lastReportAt = -Infinity;
  #windowMs;

  constructor({ windowMs = 1500 } = {}) {
    this.#windowMs = windowMs;
  }

  /** A copy or cut happened; `fromEditor` when it came from the exam editor. */
  copied(text, fromEditor) {
    this.#internal = fromEditor ? normalize(text) : '';
  }

  /** @returns {{allow: boolean, report: boolean}} */
  paste(text, now) {
    const pasted = normalize(text);
    if (pasted && this.#internal && pasted === this.#internal) return { allow: true, report: false };
    if (now - this.#lastReportAt < this.#windowMs) return { allow: false, report: false };
    this.#lastReportAt = now;
    return { allow: false, report: true };
  }
}

/**
 * Collapses the several browser events one exit produces (fullscreenchange,
 * visibilitychange, blur) into one report.
 */
export class ExitDebouncer {
  #lastAt = -Infinity;
  #windowMs;

  constructor({ windowMs = 2000 } = {}) {
    this.#windowMs = windowMs;
  }

  shouldReport(now) {
    if (now - this.#lastAt < this.#windowMs) return false;
    this.#lastAt = now;
    return true;
  }
}

/** What to report for which event, given the exam's rules; null means "ignore". */
export function violationFor(event, settings) {
  if ((event === 'fullscreen-exit' || event === 'tab-hidden') && settings.fullscreenRequired) return 'fullscreen_exit';
  if ((event === 'paste' || event === 'context-menu' || event === 'drop') && settings.blockCopyPaste) return 'copy_paste';
  return null;
}

/** Warning after a counted violation that did not block the student. */
export function violationWarning(type, counts) {
  if (type === 'fullscreen_exit') {
    const used = counts?.fullscreenExits ?? 0;
    const limit = counts?.limits?.fullscreenExits ?? 0;
    return { title: 'Fullscreen exit recorded', message: `You left fullscreen or switched away from the exam (${used} of ${limit}). Return to fullscreen now; at the limit you are removed from the exam.` };
  }
  const used = counts?.copyPasteAttempts ?? 0;
  const limit = counts?.limits?.copyPasteAttempts ?? 0;
  return { title: 'Paste blocked', message: `Only text copied inside the exam editor can be pasted (attempt ${used} of ${limit}). At the limit you are removed from the exam.` };
}

/** How the removed screen explains a removal. */
export function removalInfo(removed) {
  const reason = removed?.reason ?? '';
  const byMentor = !removed?.by ? /mentor/i.test(reason) : removed.by === 'mentor';
  const bySelf = removed?.by === 'self';
  if (bySelf) return { chip: 'SUBMITTED', title: 'Attempt closed', message: reason || 'You left the exam.' };
  if (byMentor) return { chip: 'BLOCKED BY MENTOR', title: 'Access blocked', message: 'Your mentor removed you from this exam. Contact your mentor if you think this is a mistake.' };
  return { chip: 'BLOCKED BY SYSTEM', title: 'Access blocked',
    message: `${reason || 'The proctoring limit was reached.'} Your answers so far were saved. Contact your mentor for further action.` };
}
