/**
 * The mentor's working copy of the paper. Edits apply locally at once and
 * are saved (whole paper, PUT /questions) after a short pause, one save at a
 * time; a save that fails keeps the edits and reports the error.
 */
import { fromServer, paperPayload } from '../model/questions.js';

/** @typedef {'saved'|'dirty'|'saving'|'error'} PaperStatus */

export class PaperStore {
  #questions = [];
  #save;
  #delay;
  #listeners = new Set();
  #timer = null;
  #saving = null;
  #again = false;
  #lastSaved = '';
  #status = 'saved';
  #error = null;
  #readOnly = false;

  /**
   * @param {{questions: object[], save: (payload: object[]) => Promise<object>, delay?: number}} options
   */
  constructor({ questions, save, delay = 900 }) {
    this.#save = save;
    this.#delay = delay;
    this.#questions = questions.map(fromServer);
    this.#lastSaved = JSON.stringify(paperPayload(this.#questions));
  }

  get questions() { return this.#questions; }
  get status() { return this.#status; }
  get error() { return this.#error; }
  get readOnly() { return this.#readOnly; }

  /** Stop editing (the exam ended). */
  set readOnly(value) {
    if (this.#readOnly === Boolean(value)) return;
    this.#readOnly = Boolean(value);
    this.#emit({ structure: true });
  }

  /** @param {(event: {structure: boolean, ids?: string[]}) => void} listener */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event) {
    for (const listener of [...this.#listeners]) listener(event);
  }

  find(id) {
    return this.#questions.find((q) => q.id === id) ?? null;
  }

  /** Replace from the server when nothing local is pending (another tab or a preparation step). */
  adopt(questions) {
    if (this.#status !== 'saved') return false;
    this.#questions = questions.map(fromServer);
    this.#lastSaved = JSON.stringify(paperPayload(this.#questions));
    this.#emit({ structure: true });
    return true;
  }

  /** Change one question; `structure` re-renders its editor (e.g. an option was added). */
  update(id, change, { structure = false } = {}) {
    if (this.#readOnly) return;
    const index = this.#questions.findIndex((q) => q.id === id);
    if (index < 0) return;
    const next = change(this.#questions[index]);
    if (next) this.#questions[index] = next;
    this.#changed({ structure, ids: [id] });
  }

  add(question, index = this.#questions.length) {
    if (this.#readOnly) return;
    this.#questions.splice(index, 0, question);
    this.#changed({ structure: true, ids: [question.id] });
  }

  /** Remove a question; returns an undo function. */
  remove(id) {
    const index = this.#questions.findIndex((q) => q.id === id);
    if (index < 0 || this.#readOnly) return () => {};
    const [removed] = this.#questions.splice(index, 1);
    this.#changed({ structure: true, ids: [id] });
    return () => {
      if (!this.find(removed.id)) this.add(removed, Math.min(index, this.#questions.length));
    };
  }

  move(id, delta) {
    const index = this.#questions.findIndex((q) => q.id === id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= this.#questions.length || this.#readOnly) return;
    const [question] = this.#questions.splice(index, 1);
    this.#questions.splice(target, 0, question);
    this.#changed({ structure: true, ids: [id] });
  }

  #changed(event) {
    this.#setStatus(this.#saving ? 'saving' : 'dirty');
    this.#emit(event);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush().catch(() => {}), this.#delay);
  }

  #setStatus(status, error = null) {
    this.#status = status;
    this.#error = error;
    this.#emit({ structure: false, status: true });
  }

  /** Save now if anything changed; resolves when the paper on the server matches. Rejects on failure. */
  async flush() {
    clearTimeout(this.#timer);
    if (this.#saving) {
      this.#again = true;
      await this.#saving.catch(() => {});
      return this.flush();
    }
    const payload = paperPayload(this.#questions);
    const body = JSON.stringify(payload);
    if (body === this.#lastSaved) {
      this.#setStatus('saved');
      return null;
    }
    this.#setStatus('saving');
    this.#saving = this.#save(payload);
    try {
      const result = await this.#saving;
      this.#lastSaved = body;
      this.#merge(result?.questions ?? []);
      this.#saving = null;
      if (this.#again || JSON.stringify(paperPayload(this.#questions)) !== body) {
        this.#again = false;
        return this.flush();
      }
      this.#setStatus('saved');
      return result;
    } catch (error) {
      this.#saving = null;
      this.#again = false;
      this.#setStatus('error', error);
      throw error;
    }
  }

  /** Take server-owned fields (answer key state, image urls) without touching local edits. */
  #merge(serverQuestions) {
    const byId = new Map(serverQuestions.map((q) => [q.id, q]));
    for (const q of this.#questions) {
      const server = byId.get(q.id);
      if (!server) continue;
      if (q.query && server.query) q.query.answerKey = server.query.answerKey ?? null;
      if (Array.isArray(server.media)) {
        const refs = new Map(server.media.map((m) => [m.id, m]));
        q.media = q.media.map((m) => ({ ...m, ...refs.get(m.id) }));
      }
    }
    this.#emit({ structure: false, ids: [...byId.keys()], merged: true });
  }

  dispose() {
    clearTimeout(this.#timer);
    this.#listeners.clear();
  }
}
