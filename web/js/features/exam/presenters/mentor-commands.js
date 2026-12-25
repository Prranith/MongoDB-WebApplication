/**
 * Mentor actions on the exam as a whole (Command pattern). Each command is an
 * object with `execute({exam, store})` that asks for confirmation, calls the
 * lifecycle service and reports the outcome; it resolves true when the exam
 * changed (the console then reloads). The console looks commands up by the
 * action name of the button, so a new action is one more entry here.
 * DOM-free: dialogs and toasts come in through the `ui` port.
 */
import { formatWhen } from '../model/time.js';

/**
 * @typedef {object} CommandUi
 * @property {(title: string, body: string, options?: object) => Promise<boolean>} confirm
 * @property {(message: string, options?: object) => void} toast
 * @property {(error: unknown, fallback?: string) => void} toastError
 */

/**
 * @typedef {object} MentorCommand
 * @property {(context: {exam: object, store: import('../services/paper-store.js').PaperStore}) => Promise<boolean>} execute
 */

/** Run `task`; report a failure and resolve false instead of rejecting. */
async function attempt(ui, task) {
  try {
    await task();
    return true;
  } catch (error) {
    ui.toastError(error);
    return false;
  }
}

/** Start now (cancelling a schedule after asking), once the paper is ready. */
const startCommand = ({ lifecycle, ui, readyToOpen }) => ({
  async execute({ exam, store }) {
    const pending = lifecycle.schedulePending(exam);
    if (pending && !await ui.confirm('Start now?', `The exam is scheduled for ${formatWhen(exam.schedule.startAt)}. Starting now cancels the schedule.`, { confirmLabel: 'Start now' })) return false;
    if (!await readyToOpen(exam.roomId, store, 'Start')) return false;
    if (!pending && !await ui.confirm('Start the exam?', 'Students in the waiting room get the paper at once.', { confirmLabel: 'Start exam' })) return false;
    return attempt(ui, async () => {
      const result = await lifecycle.start(exam, store.questions);
      ui.toast(result.alreadyLive ? 'The exam was already live.' : 'The exam is live.', { kind: 'success' });
    });
  },
});

/** Confirm the scheduled start, once the paper is ready. */
const confirmCommand = ({ lifecycle, ui, readyToOpen }) => ({
  async execute({ exam, store }) {
    if (!exam.schedule?.startAt) return false;
    if (!await readyToOpen(exam.roomId, store, 'Confirm')) return false;
    return attempt(ui, async () => {
      await lifecycle.confirmSchedule(exam, store.questions);
      ui.toast(`Confirmed: the exam opens by itself at ${formatWhen(exam.schedule.startAt)}.`, { kind: 'success' });
    });
  },
});

const endCommand = ({ lifecycle, ui }) => ({
  async execute({ exam }) {
    if (!await ui.confirm('End the exam?', 'Students can no longer answer. Results are e-mailed to you.', { confirmLabel: 'End exam', danger: true })) return false;
    return attempt(ui, async () => {
      const result = await lifecycle.end(exam);
      ui.toast(result.alreadyEnded ? 'The exam had already ended.' : 'The exam has ended.', { kind: 'success' });
    });
  },
});

const lockCommand = ({ lifecycle, ui }) => ({
  execute: ({ exam }) => attempt(ui, async () => {
    await lifecycle.toggleLock(exam);
    ui.toast(exam.locked ? 'New students can join again.' : 'Joining is locked: only students already in can continue.', { kind: 'success' });
  }),
});

const deleteCommand = ({ lifecycle, ui }) => ({
  async execute({ exam }) {
    const body = lifecycle.needsForce(exam)
      ? 'This deletes the exam with all answers and results. Download the archive first if you need it.'
      : 'The room and its paper are deleted.';
    if (!await ui.confirm('Delete this exam?', body, { confirmLabel: 'Delete', danger: true })) return false;
    return attempt(ui, async () => {
      await lifecycle.remove(exam);
      ui.toast('Exam deleted.', { kind: 'success' });
    });
  },
});

/**
 * The command registry, keyed by the buttons' action names.
 * @param {{lifecycle: import('../services/exam-lifecycle.js').ExamLifecycle, ui: CommandUi,
 *          readyToOpen: (roomId: string, store: object, action: string) => Promise<boolean>}} deps
 * @returns {Record<string, MentorCommand>}
 */
export function createMentorCommands(deps) {
  const start = startCommand(deps);
  return Object.freeze({
    start, 'start-now': start, confirm: confirmCommand(deps), end: endCommand(deps), lock: lockCommand(deps),
    delete: deleteCommand(deps),
  });
}
