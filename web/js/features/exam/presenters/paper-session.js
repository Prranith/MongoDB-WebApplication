/**
 * The student's live paper (presenter, MVP with a passive view). Owns the
 * attempt: the questions and the current one, the answer book, autosave, the
 * deadline and its warnings, violation reports, following paper updates from
 * the mentor, and ending the attempt when the exam ends, the student is
 * removed or finishes. DOM-free: the view (views/student/paper.js) renders
 * what it is told through the PaperView interface; timers, the poller and the
 * Proctor stay in the view and call in here.
 */
import { AnswerBook } from '../model/answers.js';
import { attemptOver } from '../model/exam-phase.js';
import { violationWarning } from '../model/proctoring.js';
import { studentPollDelay } from '../model/schedule.js';
import { Deadline } from '../model/time.js';
import { AutosaveQueue } from '../services/autosave.js';
import { StudentWork } from '../services/student-work.js';

/** Seconds left at which the student is warned once. */
const WARNINGS = [300, 60];
/** Error codes of a violation report or a finish that mean the attempt is already over. */
const REPORT_ENDS = new Set(['PARTICIPANT_REMOVED', 'PARTICIPANT_FINISHED', 'EXAM_NOT_LIVE']);
const FINISH_ENDS = new Set(['ALREADY_SUBMITTED', 'PARTICIPANT_FINISHED', 'EXAM_ENDED', 'EXAM_NOT_LIVE', 'PARTICIPANT_REMOVED']);

/**
 * @typedef {object} PaperView
 * @property {(q: object, index: number, total: number) => void} showQuestion  render the question and mount its runner
 * @property {() => void} showEmpty
 * @property {(questions: object[], book: AnswerBook, current: number) => void} paintNav
 * @property {(progress: {answered: number, total: number}) => void} paintProgress
 * @property {(state: string) => void} paintSave
 * @property {(show: boolean, counts: object|null) => void} paintGate
 * @property {() => boolean} isFullscreen
 */

export class PaperSession {
  #exams;
  #proctoring;
  #positions;
  #ui;
  #view;
  #onDone;
  #isAborted;
  #warned = new Set();
  exam;
  questions;
  current;
  counts = null;
  done = false;

  /**
   * @param {{exam: object, exams: import('../../../api/exams.js').ExamsApi,
   *          proctoring: import('../services/proctoring-reporter.js').ProctoringReporter,
   *          positions: {get: Function, set: Function}, ui: object, view: PaperView,
   *          onDone: () => void, isAborted: () => boolean}} deps
   */
  constructor({ exam, exams, proctoring, positions, ui, view, onDone, isAborted }) {
    Object.assign(this, { exam, questions: exam.questions ?? [] });
    this.#exams = exams;
    this.#proctoring = proctoring;
    this.#positions = positions;
    this.#ui = ui;
    this.#view = view;
    this.#onDone = onDone;
    this.#isAborted = isAborted;
    this.current = Math.min(Number(positions.get(this.#positionKey, 0)) || 0, Math.max(0, this.questions.length - 1));
    this.book = new AnswerBook(this.questions);
    this.deadline = new Deadline();
    this.deadline.set(exam.remainingSeconds);
    this.work = new StudentWork({
      exams, roomId: this.roomId, book: this.book, ui,
      onFatal: () => this.finishUp(),
      onChanged: () => this.#paintBook(),
      onPaperChanged: () => this.refreshPaper(),
    });
    this.autosave = new AutosaveQueue({
      save: (questionId) => this.work.autosave(this.questions.find((q) => q.id === questionId) ?? { id: questionId }),
      onState: (questionId, state) => view.paintSave(state),
    });
  }

  get roomId() { return this.exam.roomId; }
  get studentId() { return this.exam.me.studentId; }
  get #positionKey() { return `pos:${this.roomId}:${this.studentId}`; }

  /** True while an answer is waiting to be saved (warn before leaving). */
  get busy() { return this.autosave.busy; }

  /** Show the first question, then restore the saved answers. */
  start() {
    this.#view.paintProgress(this.book.progress());
    this.show(this.current);
    this.#exams.submissions(this.roomId, this.studentId).then((result) => {
      if (this.#isAborted()) return;
      this.book.restore(result.items ?? []);
      this.show(this.current);
      this.#view.paintProgress(this.book.progress());
    }).catch((error) => this.work.failed(error));
  }

  /** An answer changed (from a runner). */
  changed(q) {
    this.autosave.schedule(q.id);
    this.#paintBook();
  }

  /** Show question `index` (clamped) and remember the position. */
  show(index) {
    if (!this.questions.length) return this.#view.showEmpty();
    this.current = Math.max(0, Math.min(index, this.questions.length - 1));
    this.#positions.set(this.#positionKey, this.current);
    this.#view.showQuestion(this.questions[this.current], this.current, this.questions.length);
    this.#view.paintNav(this.questions, this.book, this.current);
    return undefined;
  }

  /** Move to another question, saving the current one first. */
  go(index) {
    const q = this.questions[this.current];
    if (q) this.autosave.flush(q.id);
    this.show(index);
  }

  /** End the attempt once: save what is pending, then hand over to the next screen. */
  finishUp() {
    if (this.done) return;
    this.done = true;
    this.autosave.flushAll().catch(() => {}).finally(() => { if (!this.#isAborted()) this.#onDone(); });
  }

  /** The mentor changed the paper: reload it, keeping the current question when it still exists. */
  async refreshPaper() {
    try {
      const fresh = await this.#exams.get(this.roomId);
      if (this.#isAborted()) return undefined;
      if (attemptOver(fresh)) return this.finishUp();
      const id = this.questions[this.current]?.id;
      this.exam = fresh;
      this.questions = fresh.questions ?? [];
      this.book.reconcile(this.questions);
      const index = this.questions.findIndex((q) => q.id === id);
      this.show(index >= 0 ? index : this.current);
      this.#view.paintProgress(this.book.progress());
      this.#ui.toast('The mentor updated the paper.', { kind: 'info' });
    } catch (error) {
      this.work.failed(error);
    }
    return undefined;
  }

  /** One status poll: follow the deadline and paper updates, or end the attempt. */
  async poll() {
    const status = await this.#exams.status(this.roomId);
    if (this.#isAborted()) return undefined;
    if (attemptOver(status)) return this.finishUp();
    this.deadline.set(status.remainingSeconds);
    if (status.paperVersion !== this.exam.paperVersion) await this.refreshPaper();
    return undefined;
  }

  /** Poll fast once time is up (the server ends the exam), otherwise by class size. */
  pollDelay() {
    return this.deadline.secondsLeft() === 0 ? 2000 : studentPollDelay(this.exam.participantCount);
  }

  /**
   * Every second: warn at 5 and 1 minutes left, save everything when time is up.
   * @returns {{seconds: number|null, expired: boolean}}  expired: poll now
   */
  tick() {
    const seconds = this.deadline.secondsLeft();
    for (const mark of WARNINGS) {
      if (seconds !== null && seconds <= mark && seconds > 0 && !this.#warned.has(mark)) {
        this.#warned.add(mark);
        this.#ui.toast(`${mark / 60} minute${mark === 60 ? '' : 's'} left. Submit your answers.`, { kind: 'warning', timeout: 8000 });
      }
    }
    if (seconds === 0) this.autosave.flushAll().catch(() => {});
    return { seconds, expired: seconds === 0 };
  }

  /** Show the fullscreen gate while fullscreen is required but off. */
  paintGate(isFullscreen) {
    const show = Boolean(this.exam.settings?.fullscreenRequired) && !isFullscreen && !this.done;
    this.#view.paintGate(show, this.counts);
  }

  /** The Proctor's report callback: a no-op while the proctoring service is off. */
  get reporter() {
    return this.#proctoring.available ? (type) => this.report(type) : () => {};
  }

  /** Report a violation; the server may end the attempt at the limit. */
  async report(type) {
    if (this.done) return undefined;
    try {
      this.counts = await this.#proctoring.report(this.roomId, this.studentId, type);
      if (this.counts.blocked) return this.finishUp();
      if (type === 'copy_paste') this.#ui.toast(violationWarning(type, this.counts).message, { kind: 'warning', timeout: 7000 });
      this.paintGate(this.#view.isFullscreen());
    } catch (error) {
      if (REPORT_ENDS.has(error?.code)) this.finishUp();
    }
    return undefined;
  }

  /** The lines of the "Finish the exam?" dialog. */
  finishSummary() {
    const { answered, total } = this.book.progress();
    const drafts = this.questions.filter((q) => this.book.status(q) === 'draft' && this.book.hasValue(q)).length;
    const lines = [`You answered ${answered} of ${total} question(s).`];
    if (drafts) lines.push(`${drafts} answer(s) are drafts that were never submitted; drafts are graded when the exam ends.`);
    lines.push('After finishing you cannot change your answers.');
    return lines;
  }

  /**
   * Finish the attempt after confirming.
   * @param {{busy?: (on: boolean) => void}} [options]  busy: the finish request is running
   */
  async finish({ busy = () => {} } = {}) {
    await this.autosave.flushAll().catch(() => {});
    if (!await this.#ui.confirm('Finish the exam?', this.finishSummary().join('\n'), { confirmLabel: 'Finish exam', danger: true })) return;
    busy(true);
    try {
      await this.#exams.finish(this.roomId, this.studentId);
      this.finishUp();
    } catch (error) {
      busy(false);
      if (FINISH_ENDS.has(error?.code)) this.finishUp();
      else this.#ui.toastError(error);
    }
  }

  /** The screen is going away: save what is pending and stop. */
  dispose() {
    this.done = true;
    this.autosave.flushAll().catch(() => {});
    this.autosave.dispose();
  }

  #paintBook() {
    this.#view.paintNav(this.questions, this.book, this.current);
    this.#view.paintProgress(this.book.progress());
  }
}
