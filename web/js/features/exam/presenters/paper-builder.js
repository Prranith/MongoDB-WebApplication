/**
 * The Paper tab (presenter): which question is selected, adding, moving and
 * deleting questions with a timed undo, the save status line, and importing
 * or exporting a paper file. Paper edits go to the PaperStore; the undo bar is
 * observable state ({undo}: its text, or null when hidden). DOM-free: the
 * importer, exporter, reload, toasts and timers are injected.
 */
import { Store } from '../../../core/store.js';
import { readPaperFile } from '../model/paper-transfer.js';
import { maxScore, newQuestion } from '../model/questions.js';

const STATUS_TEXT = { saved: 'All changes saved', dirty: 'Unsaved changes…', saving: 'Saving…', error: 'Not saved' };
export const UNDO_MS = 8000;

export class PaperBuilder {
  #store;
  #getExam;
  #importPaper;
  #exportPaper;
  #reload;
  #ui;
  #timers;
  #restore = null;
  #undoTimer = null;

  /**
   * @param {{store: import('../services/paper-store.js').PaperStore, getExam: () => object,
   *          importPaper: (paper: object, options: object) => Promise<unknown>,
   *          exportPaper: (exam: object) => Promise<{questions: number, datasets: number, images: number}>,
   *          reload: () => Promise<void>, ui: {toast: Function, toastError: Function, confirm: Function},
   *          timers?: {setTimeout: Function, clearTimeout: Function}}} deps
   */
  constructor({ store, getExam, importPaper, exportPaper, reload, ui, timers = globalThis }) {
    this.#store = store;
    this.#getExam = getExam;
    this.#importPaper = importPaper;
    this.#exportPaper = exportPaper;
    this.#reload = reload;
    this.#ui = ui;
    this.#timers = timers;
    this.selected = store.questions[0]?.id ?? null;
    this.state = new Store({ undo: null });
  }

  get questions() { return this.#store.questions; }
  get readOnly() { return this.#store.readOnly; }

  /** The save status line: {tone, text, error, summary}. */
  status() {
    const store = this.#store;
    const questions = store.questions;
    return {
      tone: store.status,
      text: store.readOnly ? 'Read only: the exam has ended' : STATUS_TEXT[store.status],
      error: store.status === 'error' ? store.error?.message ?? '' : '',
      summary: `${questions.length} question(s) · ${maxScore(questions)} marks`,
    };
  }

  /** The question to edit (the first one when the selection is gone) and a key that changes when the editor must be rebuilt. */
  editorTarget() {
    const questions = this.#store.questions;
    if (questions.findIndex((q) => q.id === this.selected) < 0) this.selected = questions[0]?.id ?? null;
    const index = questions.findIndex((q) => q.id === this.selected);
    return { id: this.selected, index, key: `${this.selected}:${index}:${this.#store.readOnly}` };
  }

  select(id) {
    this.selected = id;
  }

  /** Add a new question of `type` and select it. */
  add(type) {
    const question = newQuestion(type);
    this.selected = question.id;
    this.#store.add(question);
  }

  move(id, delta) {
    this.#store.move(id, delta);
  }

  /** Delete a question, offering undo for a few seconds. */
  remove(id) {
    const index = this.#store.questions.findIndex((q) => q.id === id);
    const restore = this.#store.remove(id);
    this.#timers.clearTimeout(this.#undoTimer);
    this.#restore = restore;
    this.state.set({ undo: `Question ${index + 1} deleted.` });
    this.#undoTimer = this.#timers.setTimeout(() => {
      this.state.set({ undo: null });
      this.#restore = null;
    }, UNDO_MS);
  }

  undo() {
    this.#restore?.();
    this.#restore = null;
    this.state.set({ undo: null });
  }

  /** Save again after a failed save. */
  retry() {
    this.#store.flush().catch(() => {});
  }

  /**
   * Import a paper file after the current questions (asks first).
   * @param {{text: () => Promise<string>}} file
   */
  async importFile(file) {
    let paper;
    try {
      paper = readPaperFile(await file.text());
    } catch (error) {
      return this.#ui.toastError(error, 'That file is not a paper export.');
    }
    if (!await this.#ui.confirm('Import paper?', `${paper.questions.length} question(s) and ${paper.datasets.length} dataset(s) are added after the current questions.`, { confirmLabel: 'Import' })) return undefined;
    try {
      await this.#store.flush();
      await this.#importPaper(paper, { existing: this.#store.questions, existingDatasets: this.#getExam().datasets ?? [] });
      await this.#reload();
      this.#ui.toast('Paper imported.', { kind: 'success' });
    } catch (error) {
      this.#ui.toastError(error);
    }
    return undefined;
  }

  /** Save, then download the paper file. */
  async exportFile() {
    try {
      await this.#store.flush();
      const result = await this.#exportPaper({ ...this.#getExam(), questions: this.#store.questions });
      this.#ui.toast(`Exported ${result.questions} question(s), ${result.datasets} dataset(s), ${result.images} image(s).`, { kind: 'success' });
    } catch (error) {
      this.#ui.toastError(error);
    }
  }

  dispose() {
    this.#timers.clearTimeout(this.#undoTimer);
  }
}
