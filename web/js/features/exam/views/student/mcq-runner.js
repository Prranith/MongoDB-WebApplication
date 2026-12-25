/** Answering a multiple choice question: choose, then submit (re-submitting replaces the answer). */
import { html, on, render } from '../../../../core/dom.js';
import { formatWhen } from '../../model/time.js';
import { withBusy } from '../shared/ui.js';

/**
 * @param {HTMLElement} host
 * @param {{q: object, book: object, work: object, changed: (q: object) => void}} options
 * @returns {() => void}
 */
export function mountMcqRunner(host, { q, book, work, changed }) {
  const paint = () => {
    const chosen = new Set(book.selectedOptions(q));
    const multi = Boolean(q.mcq?.multiSelect);
    const status = book.status(q);
    render(host, html`
      <div class="exam-mcq-run">
        <p class="muted exam-small">${multi ? 'Choose all that apply.' : 'Choose one answer.'}</p>
        <div class="exam-mcq-choices" role="${multi ? 'group' : 'radiogroup'}">
          ${(q.mcq?.options ?? []).map((text, index) => html`
            <button type="button" class="exam-choice ${chosen.has(index) ? 'is-chosen' : ''}" role="${multi ? 'checkbox' : 'radio'}"
                    aria-checked="${chosen.has(index)}" data-exam-mcq-choice="${index}">
              <span class="exam-choice-mark" aria-hidden="true">${String.fromCharCode(65 + index)}</span>
              <span class="exam-choice-text">${text}</span>
            </button>`)}
        </div>
        <div class="exam-run-actions">
          <button type="button" class="btn btn-primary" data-exam-mcq-submit data-rate-limited ${chosen.size ? '' : 'disabled'}>
            ${status === 'submitted' ? 'Submit again' : 'Submit answer'}</button>
          <span class="muted exam-small" aria-live="polite">${status === 'submitted' ? `Answer submitted${book.graded(q)?.submittedAt ? ` · ${formatWhen(book.graded(q).submittedAt)}` : ''}.`
            : status === 'draft' && chosen.size ? 'Not submitted yet (saved as a draft).' : ''}</span>
        </div>
      </div>`);
  };

  const offs = [
    on(host, 'click', '[data-exam-mcq-choice]', (event, button) => {
      book.chooseOption(q, Number(button.dataset.examMcqChoice));
      changed(q);
      paint();
      host.querySelector(`[data-exam-mcq-choice="${button.dataset.examMcqChoice}"]`)?.focus();
    }),
    on(host, 'click', '[data-exam-mcq-submit]', (event, button) => withBusy(button, async () => {
      const result = await work.submit(q);
      if (result && host.isConnected) paint();
    }, 'Submitting…')),
  ];
  paint();
  return () => offs.forEach((off) => off());
}
