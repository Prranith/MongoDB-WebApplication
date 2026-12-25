/**
 * Presenters of the student's answer areas for coding and query questions:
 * the answer state, the "write something first" rule and the run / check /
 * submit actions. Each action resolves an outcome the runner view renders
 * ({kind: 'error'|'grade'|'samples'|'custom'|'query', value}) or null when
 * the call failed (already reported). DOM-free; `work` is a StudentWork.
 */

/** @typedef {{kind: 'error'|'grade'|'samples'|'custom'|'query', value: unknown}} Outcome */

const outcome = (kind, value) => ({ kind, value });

/** What coding and query answers share: the last grade, check and submit. */
export class AnswerActions {
  /**
   * @param {{q: object, book: import('../model/answers.js').AnswerBook, work: import('../services/student-work.js').StudentWork,
   *          changed: (q: object) => void, emptyMessage: string}} deps
   */
  constructor({ q, book, work, changed, emptyMessage }) {
    this.q = q;
    this.book = book;
    this.work = work;
    this.changed = () => changed(q);
    this.emptyMessage = emptyMessage;
  }

  /** The graded result to show when the question opens (its submitted answer), or null. */
  get lastGrade() {
    return this.book.status(this.q) === 'submitted' ? this.book.graded(this.q) ?? null : null;
  }

  get empty() {
    return !this.book.hasValue(this.q);
  }

  /** @returns {Outcome} */
  emptyOutcome() {
    return outcome('error', this.emptyMessage);
  }

  /** Grade without recording a submission. @returns {Promise<Outcome|null>} */
  check(progressHost) {
    return this.#grade({ dryRun: true, progressHost });
  }

  /** @returns {Promise<Outcome|null>} */
  submit(progressHost) {
    return this.#grade({ progressHost });
  }

  async #grade(options) {
    if (this.empty) return this.emptyOutcome();
    const result = await this.work.submit(this.q, options);
    return result ? outcome('grade', result) : null;
  }
}

/** A coding answer: language, code per language, reset, and runs on samples or custom input. */
export class CodeAnswer extends AnswerActions {
  #confirm;
  mode = 'samples';

  /** @param {ConstructorParameters<typeof AnswerActions>[0] & {confirm: (title: string, body: string, options?: object) => Promise<boolean>}} deps */
  constructor({ confirm, ...deps }) {
    super({ ...deps, emptyMessage: 'Write some code first.' });
    this.#confirm = confirm;
  }

  get language() {
    return this.book.language(this.q);
  }

  get code() {
    return this.book.code(this.q);
  }

  /** The editor changed. */
  setCode(value) {
    if (value === this.code) return;
    this.book.setCode(this.q, this.language, value);
    this.changed();
  }

  /** Switch language; resolves the code kept for it. */
  setLanguage(language) {
    this.book.setLanguage(this.q, language);
    this.changed();
    return this.code;
  }

  setMode(mode) {
    this.mode = mode;
  }

  /** Replace the code with the starter template after confirming; resolves the new code or null. */
  async reset() {
    if (!await this.#confirm('Reset your code?', 'Your code in this language is replaced by the starting template.', { confirmLabel: 'Reset', danger: true })) return null;
    const starter = this.q.coding?.templates?.[this.language]?.starterCode ?? '';
    this.book.setCode(this.q, this.language, starter);
    this.changed();
    return starter;
  }

  /** Run on the samples, or on `stdin` in custom mode. @returns {Promise<Outcome|null>} */
  async run(stdin, progressHost) {
    if (this.empty) return this.emptyOutcome();
    const result = await this.work.run(this.q, { mode: this.mode, stdin, progressHost });
    if (!result) return null;
    return outcome(this.mode === 'custom' ? 'custom' : 'samples', result);
  }
}

/** A MongoDB or SQL answer: the query, runs on the datasets and their schemas. */
export class QueryAnswer extends AnswerActions {
  #names = new Map();

  /** @param {ConstructorParameters<typeof AnswerActions>[0]} deps */
  constructor(deps) {
    super({ ...deps, emptyMessage: 'Write a query first.' });
  }

  get sql() {
    return this.q.type === 'sql_query';
  }

  get datasetIds() {
    return this.q.query?.datasetIds ?? [];
  }

  get queryText() {
    return this.book.query(this.q, '');
  }

  setQuery(value) {
    this.book.setQuery(this.q, value);
    this.changed();
  }

  /** @returns {Promise<Outcome|null>} */
  async run() {
    if (this.empty) return this.emptyOutcome();
    const result = await this.work.query(this.q);
    if (!result) return null;
    return result.error ? outcome('error', result.error) : outcome('query', result);
  }

  /** The dialog title for a dataset: its name once read. */
  datasetTitle(id) {
    return this.#names.get(id) ?? 'Dataset';
  }

  /** Read a dataset's schema (rejects on failure). */
  async schema(id) {
    const schema = await this.work.datasetSchema(id);
    this.#names.set(id, schema.name);
    return schema;
  }
}
