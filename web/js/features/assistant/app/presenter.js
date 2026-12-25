/**
 * AssistantPresenter (MVP, Passive View): the CodeLeaf AI conversation
 * without DOM. It owns the request in flight, the last review, whether its
 * correction is applied, and the "Suggest fix" toggle; it talks to the
 * assistant API and the WorkbenchApi, and tells a passive view what to show.
 *
 * The view (views/panel.js) implements `AssistantView`; feedback (toasts,
 * confirmations) arrives through injected ports, so the rules are testable
 * in node with fakes.
 */
import { PRESETS, buildRequest, splitNotes } from '../domain/review.js';

export const OWNER = 'assistant';
const UNAVAILABLE = 'The assistant could not answer. Try again in a moment.';

/**
 * @typedef {object} AssistantView
 * @property {() => string} instruction               the composer text
 * @property {(text: string) => void} setInstruction
 * @property {() => void} focusComposer
 * @property {(busy: boolean) => void} setBusy        the Ask button while a request runs
 * @property {(on: boolean) => void} setAutoFix
 * @property {(label: string) => void} showContext
 * @property {() => void} showEmpty
 * @property {(instruction: string) => void} showBusy
 * @property {(instruction: string, message: string) => void} showError
 * @property {(review: ReviewModel) => (void|Promise<void>)} showReview
 */

/**
 * @typedef {object} ReviewModel
 * @property {string} path
 * @property {string} original      file content that was reviewed
 * @property {string} instruction
 * @property {object} data          the API answer {summary, suggestion, correctedCode, provider, lineNotes}
 * @property {{line: number, message: string, kind: string}[]} markers
 * @property {string[]} general
 * @property {boolean} applied
 */

export class AssistantPresenter {
  #api;
  #workbench;
  #auth;
  #feedback;
  #view = null;
  #busy = null;          // AbortController of the request in flight
  #review = null;        // ReviewModel without `applied`
  #applied = false;
  #autoFix = false;

  /**
   * @param {object} deps
   * @param {{review: (request: object, options: {signal: AbortSignal}) => Promise<object>}} deps.api
   * @param {object} deps.workbench WorkbenchApi
   * @param {{signedIn: () => boolean, requireSignIn: (then: () => void) => void}} deps.auth
   * @param {{toast: (message: string, options?: object) => void,
   *          confirm: (title: string, body: string, options?: object) => Promise<boolean>}} deps.feedback
   */
  constructor({ api, workbench, auth, feedback }) {
    this.#api = api;
    this.#workbench = workbench;
    this.#auth = auth;
    this.#feedback = feedback;
  }

  /** Bind the view and draw the initial state. @param {AssistantView} view */
  attach(view) {
    this.#view = view;
    this.activeChanged();
    view.showEmpty();
  }

  get busy() { return Boolean(this.#busy); }
  get autoFix() { return this.#autoFix; }
  /** The current review as the view renders it, or null. @returns {ReviewModel|null} */
  get review() { return this.#review ? { ...this.#review, applied: this.#applied } : null; }

  /** What the composer is about (the header line). */
  contextLabel() {
    const file = this.#workbench.activeFile();
    return file && !file.readOnly ? `Whole file: ${file.name}` : 'Open a file to ask about it';
  }

  /** Send the composer text about the active file. */
  async ask() {
    if (this.#busy) return;
    const file = this.#workbench.activeFile();
    if (!file || file.readOnly) { this.#feedback.toast('Open a file first, then ask about it.'); return; }
    if (!file.content.trim()) { this.#feedback.toast('The file is empty: write some code first.'); return; }
    if (!this.#auth.signedIn()) { this.#auth.requireSignIn(() => this.ask()); return; }
    const request = buildRequest(file, { instruction: this.#view.instruction(), autoFix: this.#autoFix });
    this.#busy = new AbortController();
    this.#view.setBusy(true);
    this.#view.showBusy(request.instruction);
    try {
      const data = await this.#api.review(request, { signal: this.#busy.signal });
      const { markers, general } = splitNotes(data.lineNotes, file.content.split('\n').length);
      this.#review = { path: file.path, original: file.content, instruction: request.instruction, data, markers, general };
      this.#applied = false;
      this.#view.setInstruction('');
      this.#markReviewed();
      await this.#showReview();
    } catch (error) {
      this.#failed(error, request.instruction);
    } finally {
      this.#busy = null;
      this.#view.setBusy(false);
    }
  }

  /** Replace the reviewed file with the corrected code (after confirmation). */
  async apply() {
    const review = this.#review;
    if (!review) return;
    const { confirm, toast } = this.#feedback;
    const ok = await confirm('Apply the suggested change?', `${review.path.split('/').pop()} will be replaced with the corrected code. You can undo it.`, { confirmLabel: 'Apply' });
    if (!ok) return;
    if (!this.#focusReviewed({ required: true })) {
      toast('The reviewed file no longer exists.', { kind: 'error' });
      return;
    }
    const current = this.#workbench.readFile(review.path)?.content;
    if (current !== review.original && !(await confirm('The file changed since the review', 'Apply the suggestion anyway? Your newer edits will be replaced.', { confirmLabel: 'Apply anyway', danger: true }))) return;
    if (!this.#workbench.replaceContent(review.data.correctedCode)) {
      toast('Could not change the file (is it open in the editor?).', { kind: 'error' });
      return;
    }
    this.#applied = true;
    this.#workbench.markLines(OWNER, []);
    toast('Change applied. Use Undo to revert.', { kind: 'success', timeout: 2500 });
    await this.#showReview();
  }

  /** Revert an applied correction. */
  async undo() {
    if (!this.#review) return;
    this.#focusReviewed();
    this.#workbench.undo();
    this.#applied = false;
    this.#markReviewed();
    await this.#showReview();
  }

  /** Start over: cancel the request, forget the review, prefill the first preset. */
  reset() {
    this.#busy?.abort();
    this.#review = null;
    this.#workbench.markLines(OWNER, []);
    this.#view.setInstruction(PRESETS[0].instruction);
    this.#view.showEmpty();
    this.#view.focusComposer();
  }

  toggleAutoFix() {
    this.#autoFix = !this.#autoFix;
    this.#view.setAutoFix(this.#autoFix);
  }

  /** Put a quick request into the composer. */
  usePreset(id) {
    this.#view.setInstruction(PRESETS.find((p) => p.id === id)?.instruction ?? '');
    this.#view.focusComposer();
  }

  /** Jump to a line note of the review. */
  revealLine(line) {
    if (this.#review) this.#focusReviewed();
    this.#workbench.revealLine(Number(line));
  }

  close() { this.#workbench.closeTool(OWNER); }

  /** The active file changed: refresh the context line and the gutter notes. */
  activeChanged() {
    this.#view?.showContext(this.contextLabel());
    this.#markReviewed();
  }

  dispose() {
    this.#busy?.abort();
    this.#workbench.markLines(OWNER, []);
  }

  #failed(error, instruction) {
    if (error?.name === 'AbortError') return;
    if (error?.status === 401) {
      this.#auth.requireSignIn(() => this.ask());
      this.#view.showEmpty();
      return;
    }
    this.#view.showError(instruction, error?.message || UNAVAILABLE);
  }

  /** Make the reviewed file active. With `required`, false when it cannot be opened. */
  #focusReviewed({ required = false } = {}) {
    const { path } = this.#review;
    if (this.#workbench.activeFile()?.path === path) return true;
    const opened = this.#workbench.openFile(path);
    return required ? Boolean(opened) : true;
  }

  #markReviewed() {
    if (this.#review && this.#workbench.activeFile()?.path === this.#review.path) this.#workbench.markLines(OWNER, this.#review.markers);
  }

  #showReview() { return this.#view.showReview(this.review); }
}
