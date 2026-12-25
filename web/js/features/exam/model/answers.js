/**
 * A student's answers during the exam: what is typed or chosen per question,
 * whether it is a draft or submitted, and the wire payload for each (shaped by
 * the question's kind, question-kinds.js).
 */
import { questionKind } from './question-kinds.js';

/** @typedef {'unattempted'|'draft'|'submitted'} AnswerStatus */

const emptyEntry = () => ({ status: 'unattempted', selectedOptions: [], language: '', code: {}, query: null, graded: null });

export class AnswerBook {
  #entries = new Map();
  #questions = new Map();

  /** @param {object[]} questions  the student's paper */
  constructor(questions = []) {
    this.reconcile(questions);
  }

  /** Adopt a (possibly updated) paper: answers survive for questions with the same id and type. */
  reconcile(questions) {
    const previous = this.#questions;
    this.#questions = new Map(questions.map((q) => [q.id, q]));
    for (const q of questions) {
      const old = previous.get(q.id);
      if (!this.#entries.has(q.id) || (old && old.type !== q.type)) this.#entries.set(q.id, emptyEntry());
    }
    for (const id of [...this.#entries.keys()]) if (!this.#questions.has(id)) this.#entries.delete(id);
  }

  /** Restore from GET .../submissions items (latest saved answer and latest grade per question). */
  restore(records = []) {
    for (const record of records) {
      const q = this.#questions.get(record.questionId);
      if (!q) continue;
      const entry = this.#entry(q);
      const answer = record.answer ?? {};
      questionKind(q.type).answer.restore(entry, answer);
      entry.graded = record.graded ?? null;
      const changedSinceGrade = record.draftSavedAt && record.submittedAt && Date.parse(record.draftSavedAt) > Date.parse(record.submittedAt);
      entry.status = record.graded && !changedSinceGrade ? 'submitted' : 'draft';
    }
  }

  #entry(q) {
    if (!this.#entries.has(q.id)) this.#entries.set(q.id, emptyEntry());
    return this.#entries.get(q.id);
  }

  status(q) { return this.#entry(q).status; }
  graded(q) { return this.#entry(q).graded; }
  selectedOptions(q) { return [...this.#entry(q).selectedOptions]; }

  /** The coding language in use (the saved one if still allowed, else the first allowed). */
  language(q) {
    const allowed = q.coding?.allowedLanguages ?? [];
    const chosen = this.#entry(q).language;
    return allowed.includes(chosen) ? chosen : allowed[0] ?? 'python';
  }

  /** Code for a language: the student's draft, else the starter template. */
  code(q, language = this.language(q)) {
    const draft = this.#entry(q).code[language];
    return draft ?? q.coding?.templates?.[language]?.starterCode ?? '';
  }

  query(q, placeholder = '') {
    return this.#entry(q).query ?? placeholder;
  }

  setLanguage(q, language) {
    this.#entry(q).language = language;
    this.#touch(q);
  }

  setCode(q, language, code) {
    this.#entry(q).code[language] = code;
    this.#touch(q);
  }

  setQuery(q, text) {
    this.#entry(q).query = text;
    this.#touch(q);
  }

  /** Click on option `index`: single choice replaces, multiple choice toggles. */
  chooseOption(q, index) {
    const entry = this.#entry(q);
    if (q.mcq?.multiSelect) {
      const set = new Set(entry.selectedOptions);
      if (set.has(index)) set.delete(index); else set.add(index);
      entry.selectedOptions = [...set].sort((a, b) => a - b);
    } else {
      entry.selectedOptions = [index];
    }
    this.#touch(q);
  }

  #touch(q) {
    this.#entry(q).status = 'draft';
  }

  /** True when there is something worth saving or submitting. */
  hasValue(q) { return questionKind(q.type).answer.hasValue(this, q); }

  /** The `answer` object of a submission. */
  payload(q) { return questionKind(q.type).answer.payload(this, q); }

  /** A stable text for "has this answer changed?" checks. */
  fingerprint(q) {
    return JSON.stringify(this.payload(q));
  }

  markSubmitted(q, graded) {
    const entry = this.#entry(q);
    entry.status = 'submitted';
    entry.graded = graded ?? entry.graded;
  }

  markDraft(q) {
    this.#touch(q);
  }

  /** {answered, total}: submitted, or with something chosen or typed. */
  progress() {
    const questions = [...this.#questions.values()];
    const answered = questions.filter((q) => this.status(q) === 'submitted' || (this.status(q) === 'draft' && this.hasValue(q))).length;
    return { answered, total: questions.length };
  }
}

/**
 * Submission keys that stay the same while the same answer is retried, so a
 * network retry never grades twice; a different answer gets a new key.
 */
export class SubmissionKeys {
  #keys = new Map();
  #newKey;

  constructor(newKey = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`) {
    this.#newKey = newKey;
  }

  keyFor(questionId, fingerprint) {
    const current = this.#keys.get(questionId);
    if (current && current.fingerprint === fingerprint) return current.key;
    const key = this.#newKey();
    this.#keys.set(questionId, { fingerprint, key });
    return key;
  }

  /** Forget the key after a definitive answer (graded or rejected). */
  settle(questionId) {
    this.#keys.delete(questionId);
  }
}
