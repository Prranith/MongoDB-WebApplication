/**
 * The mentor's exam console (presenter). Holds the exam view, the open tab
 * and the menu in an observable Store (the view repaints the keys it watches),
 * owns the paper's working copy (PaperStore), follows the server through
 * status polls (reloading the full view when the status, paper or schedule
 * changed), and runs the lifecycle commands (presenters/mentor-commands.js)
 * after saving the paper. Behaviour per exam phase comes from
 * model/exam-phase.js (State). DOM-free: toasts and navigation are injected.
 */
import { Store } from '../../../core/store.js';
import { phaseOf } from '../model/exam-phase.js';
import { Deadline, ServerClock } from '../model/time.js';
import { PaperStore } from '../services/paper-store.js';

export const CONSOLE_TABS = Object.freeze([['paper', 'Paper'], ['monitor', 'Monitor'], ['results', 'Results']]);

const isTab = (tab) => CONSOLE_TABS.some(([id]) => id === tab);

/** True when a status poll shows a change only the full exam view carries. */
export function needsFullReload(status, exam) {
  return status.status !== exam.status || status.paperVersion !== exam.paperVersion
    || (status.schedule?.startAt ?? null) !== (exam.schedule?.startAt ?? null)
    || Boolean(status.schedule?.confirmed) !== Boolean(exam.schedule?.confirmed);
}

export class MentorConsole {
  #exams;
  #rooms;
  #user;
  #navigate;
  #lifecycle;
  #commands;
  #ui;
  #isAborted;

  /**
   * @param {{exam: object, tab?: string, exams: import('../../../api/exams.js').ExamsApi,
   *          rooms: import('../services/active-exams.js').ActiveExams, user: () => object|null,
   *          navigate: (path: string, options?: object) => unknown,
   *          lifecycle: import('../services/exam-lifecycle.js').ExamLifecycle,
   *          commands: Record<string, import('./mentor-commands.js').MentorCommand>,
   *          ui: {toast: Function, toastError: Function}, isAborted?: () => boolean}} deps
   */
  constructor({ exam, tab, exams, rooms, user, navigate, lifecycle, commands, ui, isAborted = () => false }) {
    this.#exams = exams;
    this.#rooms = rooms;
    this.#user = user;
    this.#navigate = navigate;
    this.#lifecycle = lifecycle;
    this.#commands = commands;
    this.#ui = ui;
    this.#isAborted = isAborted;
    /** Observable: {exam, tab, menuOpen, paperRevision} (paperRevision: the paper was replaced from the server). */
    this.state = new Store({ exam, tab: isTab(tab) ? tab : phaseOf(exam.status).defaultTab, menuOpen: false, paperRevision: 0 });
    this.clock = new ServerClock();
    this.deadline = new Deadline();
    this.paper = new PaperStore({ questions: exam.questions ?? [], save: (questions) => this.#savePaper(questions) });
    this.paper.readOnly = phaseOf(exam.status).readOnly;
    this.clock.sync(exam.serverTime);
    this.deadline.set(exam.remainingSeconds);
  }

  get exam() { return this.state.get('exam'); }
  get tab() { return this.state.get('tab'); }
  get menuOpen() { return this.state.get('menuOpen'); }

  /** True while paper edits are not on the server yet (warn before leaving). */
  get unsaved() {
    return this.paper.status === 'dirty' || this.paper.status === 'saving';
  }

  /** Remember the room and warm the runtimes the paper needs. */
  start() {
    const exam = this.exam;
    this.#rooms.remember(this.#user()?.id, { roomId: exam.roomId, role: 'mentor', title: exam.title });
    if (exam.status !== 'ended') this.#lifecycle.warmUp(exam, this.paper.questions);
  }

  /** Open a tab; false when it is already open. */
  selectTab(tab) {
    if (tab === this.tab) return false;
    this.state.set({ tab });
    return true;
  }

  toggleMenu() { this.state.set({ menuOpen: !this.menuOpen }); }
  closeMenu() { this.state.set({ menuOpen: false }); }

  /** Merge part of the exam view (from a poll, a reload or a dialog). */
  patchExam(patch) {
    this.state.set({ exam: { ...this.exam, ...patch } });
  }

  /** Apply a newer exam view: clock, deadline, read-only paper and the phase's message. */
  apply(next) {
    const before = this.exam.status;
    const exam = { ...this.exam, ...next };
    const phase = phaseOf(exam.status);
    this.clock.sync(next.serverTime);
    this.deadline.set(exam.status === 'live' ? exam.remainingSeconds : null);
    this.paper.readOnly = phase.readOnly;
    this.state.set({ exam });
    if (exam.status !== before && phase.enterMessage) this.#ui.toast(phase.enterMessage, { kind: 'info' });
  }

  /** Re-read the full exam view (and the paper, when nothing local is pending). */
  async reload() {
    const roomId = this.exam.roomId;
    const full = await this.#exams.get(roomId);
    if (this.#isAborted()) return undefined;
    if (full.role !== 'mentor') return this.#navigate(`/exams/${roomId}`, { replace: true });
    this.apply(full);
    if (this.paper.adopt(full.questions ?? [])) this.state.set({ paperRevision: this.state.get('paperRevision') + 1 });
    return undefined;
  }

  /** One status poll. */
  async poll() {
    const status = await this.#exams.status(this.exam.roomId);
    if (this.#isAborted()) return undefined;
    if (needsFullReload(status, this.exam)) return this.reload();
    this.apply({ locked: status.locked, participantCount: status.participantCount, remainingSeconds: status.remainingSeconds,
      serverTime: status.serverTime, startedAt: status.startedAt, endedAt: status.endedAt });
    return undefined;
  }

  pollDelay() {
    return phaseOf(this.exam.status).consolePollMs;
  }

  /** A poll failed: a deleted exam sends the mentor back to the portal. */
  pollFailed(error) {
    if (error?.status !== 404) return;
    this.#ui.toast('This exam no longer exists.', { kind: 'warning' });
    this.#rooms.forget(this.#user()?.id, this.exam.roomId, { everywhere: true });
    this.#navigate('/exams', { replace: true });
  }

  /** The clock for the ticking parts; `expired`: the live timer ran out (poll now). */
  tick() {
    const secondsLeft = this.deadline.secondsLeft();
    return { now: this.clock.now(), secondsLeft, expired: secondsLeft === 0 && this.exam.status === 'live' };
  }

  /**
   * Run a lifecycle command after saving the paper; reload when it changed something.
   * @param {string} name  a key of the commands (start, start-now, confirm, end, lock)
   * @param {{busy?: (on: boolean) => void}} [options]
   */
  async execute(name, { busy = () => {} } = {}) {
    busy(true);
    try {
      await this.paper.flush();
      if (await this.#commands[name].execute({ exam: this.exam, store: this.paper })) await this.reload();
    } catch (error) {
      this.#ui.toastError(error);
    } finally {
      busy(false);
    }
  }

  /** Delete the exam (after confirming); resolves true when it is gone and the portal opens. */
  async remove() {
    await this.paper.flush().catch(() => {});
    if (!await this.#commands.delete.execute({ exam: this.exam, store: this.paper })) return false;
    this.#navigate('/exams', { replace: true });
    return true;
  }

  /** The screen is going away: save pending edits and stop. */
  dispose() {
    this.paper.flush().catch(() => {});
    this.paper.dispose();
  }

  async #savePaper(questions) {
    const result = await this.#exams.saveQuestions(this.exam.roomId, questions);
    this.patchExam({ paperVersion: result.paperVersion, schedule: result.schedule ?? this.exam.schedule, questionCount: result.questionCount });
    return result;
  }
}
