/**
 * Getting the paper ready before it opens: freeze the answer keys of query
 * questions and fill empty expected outputs from editorial solutions. DOM-free:
 * the caller shows each step through `begin(label)`, which returns a progress
 * tracker ({update, finish}).
 */
import { outputFailure, preparationSteps, withOutputs } from '../model/readiness.js';

/** @typedef {{update?: (event: object) => void, finish: (state: 'done'|'error', text?: string) => void}} StepTracker */

/** The label of one step: "Step 2 of 3: freezing the answer of Q4". */
export function stepLabel(step, index, total, number) {
  const action = step.kind === 'freeze' ? `freezing the answer of Q${number}` : `generating outputs for Q${number}`;
  return `Step ${index + 1} of ${total}: ${action}`;
}

export class PaperPreparation {
  #exams;

  /** @param {{exams: import('../../../api/exams.js').ExamsApi}} deps */
  constructor({ exams }) {
    this.#exams = exams;
  }

  /** The steps still needed for the store's paper. */
  steps(store) {
    return preparationSteps(store.questions);
  }

  /**
   * Run every step, saving the results into the paper store.
   * @param {string} roomId
   * @param {import('./paper-store.js').PaperStore} store
   * @param {{steps?: object[], begin?: (label: string) => StepTracker}} [options]
   * @returns {Promise<string[]>} failures ("Q2: …"), empty when every step worked
   */
  async run(roomId, store, { steps = this.steps(store), begin = () => ({ finish() {} }) } = {}) {
    const failures = [];
    for (const [index, step] of steps.entries()) {
      const q = store.find(step.questionId);
      if (!q) continue;
      const number = store.questions.indexOf(q) + 1;
      const tracker = begin(stepLabel(step, index, steps.length, number));
      try {
        const failure = await this.#runStep(roomId, store, step, q, tracker);
        if (failure) failures.push(`Q${number}: ${failure}`);
        tracker.finish('done');
      } catch (error) {
        tracker.finish('error', error?.message);
        failures.push(`Q${number}: ${error?.message || 'failed'}`);
      }
    }
    await store.flush();
    return failures;
  }

  /** Freeze one query question's answer key; resolves {count, frozenAt}. */
  freezeAnswerKey(roomId, questionId) {
    return this.#exams.freezeAnswerKey(roomId, questionId);
  }

  /** The frozen answer of one query question ({query, preview, ...}). */
  previewAnswerKey(roomId, questionId) {
    return this.#exams.previewAnswerKey(roomId, questionId);
  }

  /**
   * Run a coding question's editorial in `language` on every test-case input.
   * @returns {Promise<{outputs?: object[]}>}
   */
  expectedOutputs(roomId, coding, language, { onProgress } = {}) {
    const template = coding.templates[language];
    return this.#exams.testCaseOutputs(roomId, {
      language, editorialCode: template?.editorialCode ?? '', templateType: coding.templateType,
      driverCode: template?.driverCode ?? '', inputs: coding.testCases.map((tc) => tc.input),
    }, { onProgress });
  }

  /** One step; resolves a failure sentence (outputs that could not be generated) or ''. */
  async #runStep(roomId, store, step, q, tracker) {
    if (step.kind === 'freeze') {
      const key = await this.freezeAnswerKey(roomId, q.id);
      store.update(q.id, (current) => { current.query.answerKey = { frozen: true, count: key.count, frozenAt: key.frozenAt }; });
      return '';
    }
    const result = await this.expectedOutputs(roomId, q.coding, step.language, { onProgress: tracker.update });
    store.update(q.id, (current) => ({ ...current, coding: { ...current.coding, testCases: withOutputs(current.coding.testCases, result.outputs ?? []) } }), { structure: true });
    return outputFailure(result.outputs ?? []);
  }
}
