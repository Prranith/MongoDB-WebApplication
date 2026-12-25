/**
 * Getting the paper ready before it opens: freeze the answer keys of query
 * questions and fill empty expected outputs from editorial solutions, then
 * list what still cannot be graded so the mentor decides whether to go on.
 */
import { html } from '../../../../core/dom.js';
import { confirmDialog } from '../../../../ui/dialog.js';
import { createProgressBar } from '../../../../ui/progress.js';
import { paperProblems } from '../../model/readiness.js';
import { openModal } from '../shared/modal.js';

/**
 * Run the preparation steps (services/paper-preparation.js) with a progress dialog.
 * @param {import('../../app.js').ExamApp} app
 * @param {string} roomId
 * @param {import('../../services/paper-store.js').PaperStore} store
 * @returns {Promise<string[]>} failures (empty when every step worked)
 */
export async function preparePaper(app, roomId, store) {
  await store.flush();
  const steps = app.preparation.steps(store);
  if (!steps.length) return [];
  const view = openModal({ title: 'Preparing the paper', body: html`<p data-exam-prep="label" class="muted"></p><div data-exam-prep="bar"></div>` });
  const label = view.root.querySelector('[data-exam-prep="label"]');
  try {
    return await app.preparation.run(roomId, store, {
      steps,
      begin: (text) => {
        label.textContent = text;
        return createProgressBar(view.root.querySelector('[data-exam-prep="bar"]'), { compact: true });
      },
    });
  } finally {
    view.close();
  }
}

/**
 * Prepare, then ask before continuing when something still cannot be graded.
 * @returns {Promise<boolean>} true to go on
 */
export async function readyToOpen(app, roomId, store, action) {
  if (!store.questions.length) {
    return confirmDialog('The paper is empty', `Students will see no questions. ${action} anyway?`, { confirmLabel: action });
  }
  const failures = await preparePaper(app, roomId, store);
  const problems = [...failures, ...paperProblems(store.questions)];
  if (!problems.length) return true;
  const shown = problems.slice(0, 6).join('\n');
  const more = problems.length > 6 ? `\n…and ${problems.length - 6} more` : '';
  return confirmDialog('Some questions are not ready', `${shown}${more}\n\n${action} anyway?`, { confirmLabel: action, danger: true });
}
