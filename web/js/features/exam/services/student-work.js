/**
 * The student's server calls during the paper: autosave, run, query, check,
 * submit and dataset schemas. Retries of an unchanged answer reuse its
 * submission key, so a flaky network never grades twice. Errors that end the
 * attempt (removed, exam over) go to `onFatal`; a changed question refreshes
 * the paper; the rest are reported through the `ui` port. DOM-free: progress
 * bars are created by the injected `ui.progressBar` on an opaque host.
 */
import { SubmissionKeys } from '../model/answers.js';

/** Error codes that end the attempt. */
export const FATAL = new Set(['PARTICIPANT_REMOVED', 'EXAM_ENDED', 'EXAM_NOT_LIVE', 'ALREADY_SUBMITTED', 'PARTICIPANT_FINISHED', 'NOT_A_PARTICIPANT']);

export class StudentWork {
  #exams;
  #roomId;
  #book;
  #ui;
  #onFatal;
  #onChanged;
  #onPaperChanged;
  #keys;

  /**
   * @param {{exams: import('../../../api/exams.js').ExamsApi, roomId: string, book: import('../model/answers.js').AnswerBook,
   *          ui: {toast: Function, toastError: Function, progressBar?: Function},
   *          onFatal: (error: object) => void, onChanged: (q: object) => void, onPaperChanged: () => void,
   *          keys?: SubmissionKeys}} deps
   */
  constructor({ exams, roomId, book, ui, onFatal, onChanged, onPaperChanged, keys = new SubmissionKeys() }) {
    this.#exams = exams;
    this.#roomId = roomId;
    this.#book = book;
    this.#ui = ui;
    this.#onFatal = onFatal;
    this.#onChanged = onChanged;
    this.#onPaperChanged = onPaperChanged;
    this.#keys = keys;
  }

  /** Report a failed call: end the attempt, refresh the paper, or show it. */
  failed(error) {
    if (error?.name === 'AbortError') return undefined;
    if (FATAL.has(error?.code)) return this.#onFatal(error);
    if (error?.code === 'QUESTION_NOT_FOUND') {
      this.#ui.toast('This question changed. The paper is being refreshed.', { kind: 'warning' });
      return this.#onPaperChanged();
    }
    if (error?.status === 429) return undefined; // the shared rate-limit notice explains it
    return this.#ui.toastError(error);
  }

  /** Save a draft (no grading); throws so the autosave queue shows the error. */
  async autosave(q) {
    const book = this.#book;
    if (!book.hasValue(q) || book.status(q) !== 'draft') return;
    try {
      await this.#exams.submit(this.#roomId, { questionId: q.id, answer: book.payload(q), autosave: true });
    } catch (error) {
      if (FATAL.has(error?.code)) this.#onFatal(error);
      throw error;
    }
  }

  /** Grade (or dry-run) the current answer. Resolves the result, or null on failure. */
  async submit(q, { dryRun = false, progressHost = null } = {}) {
    const book = this.#book;
    const fingerprint = book.fingerprint(q);
    const submissionKey = dryRun ? undefined : this.#keys.keyFor(q.id, fingerprint);
    try {
      const result = await this.#withProgress(progressHost, dryRun ? 'Checking…' : 'Grading…', (onProgress) => this.#exams.submit(this.#roomId,
        { questionId: q.id, answer: book.payload(q), dryRun, submissionKey },
        { onProgress, idempotencyKey: submissionKey }));
      if (!dryRun) {
        this.#keys.settle(q.id);
        if (book.fingerprint(q) === fingerprint) book.markSubmitted(q, result);
        this.#onChanged(q);
      }
      return result;
    } catch (error) {
      if (!dryRun && error?.status && error.status < 500 && error.status !== 429) this.#keys.settle(q.id);
      this.failed(error);
      return null;
    }
  }

  /** Run code on the samples or on custom input. Resolves the result, or null on failure. */
  async run(q, { mode = 'samples', stdin = '', progressHost = null } = {}) {
    const answer = this.#book.payload(q);
    try {
      return await this.#withProgress(progressHost, mode === 'custom' ? 'Running your input…' : 'Running sample cases…', (onProgress) => this.#exams.run(this.#roomId,
        { questionId: q.id, language: answer.language, code: answer.code, mode, ...(mode === 'custom' ? { stdin } : {}) },
        { onProgress }));
    } catch (error) {
      this.failed(error);
      return null;
    }
  }

  /** Run a query on the question's datasets: the result, {error} for a bad query, or null. */
  async query(q) {
    try {
      return await this.#exams.query(this.#roomId, { query: this.#book.payload(q).query, kind: q.type, questionId: q.id, datasetIds: q.query?.datasetIds });
    } catch (error) {
      if ((error?.status === 400 || error?.status === 422) && !FATAL.has(error.code)) return { error: error.message };
      this.failed(error);
      return null;
    }
  }

  /** The schema and sample rows of one of the question's datasets (rejects on failure). */
  datasetSchema(datasetId) {
    return this.#exams.datasetSchema(this.#roomId, datasetId);
  }

  async #withProgress(progressHost, label, task) {
    const bar = progressHost && this.#ui.progressBar ? this.#ui.progressBar(progressHost, { compact: true, label }) : null;
    try {
      const result = await task(bar ? bar.update : undefined);
      bar?.finish('done');
      return result;
    } catch (error) {
      bar?.finish('error', error?.message || 'Failed');
      throw error;
    }
  }
}
