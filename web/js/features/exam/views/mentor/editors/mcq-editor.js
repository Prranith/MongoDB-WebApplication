/** MCQ options: text, which are correct, single or multiple choice, partial credit. */
import { html, on } from '../../../../../core/dom.js';
import { removeOption, setMultiSelect, toggleCorrect } from '../../../model/questions.js';

const MAX_OPTIONS = 20;

const hint = ({ multiSelect, partialCredit }) => {
  if (!multiSelect) return 'Mark the one correct option.';
  return partialCredit ? 'Each correct choice earns its share; any wrong choice scores 0.' : 'All correct options, and only those, must be chosen.';
};

/** The MCQ part of the editor. */
export function mcqFields(q, { readOnly }) {
  const { options, correctOptions, multiSelect, partialCredit } = q.mcq;
  const disabled = readOnly ? 'disabled' : '';
  const correct = new Set(correctOptions);
  return html`
    <div class="exam-mcq">
      <div class="exam-q-row">
        <label class="checkbox"><input type="checkbox" data-exam-mcq="multi" ${multiSelect ? 'checked' : ''} ${disabled}> Multiple correct answers</label>
        ${multiSelect ? html`<label class="checkbox"><input type="checkbox" data-exam-mcq="partial" ${partialCredit ? 'checked' : ''} ${disabled}> Partial credit</label>` : ''}
      </div>
      <p class="field-hint">${hint(q.mcq)}</p>
      <ol class="exam-mcq-options">
        ${options.map((text, index) => html`
          <li class="exam-mcq-option ${correct.has(index) ? 'is-correct' : ''}">
            <label class="exam-mcq-correct" title="Correct answer">
              <input type="${multiSelect ? 'checkbox' : 'radio'}" name="exam-mcq-correct-${q.id}" data-exam-mcq="correct" data-index="${index}" ${correct.has(index) ? 'checked' : ''} ${disabled}>
              <span class="exam-mcq-letter">${String.fromCharCode(65 + index)}</span>
            </label>
            <input class="input" data-exam-mcq="option" data-index="${index}" value="${text}" placeholder="Option ${index + 1}" maxlength="1000" ${disabled}>
            ${readOnly ? '' : html`<button type="button" class="btn btn-ghost btn-sm btn-icon" data-exam-mcq="remove" data-index="${index}" aria-label="Remove option ${index + 1}" ${options.length <= 2 ? 'disabled' : ''}>×</button>`}
          </li>`)}
      </ol>
      ${!readOnly && options.length < MAX_OPTIONS ? html`<button type="button" class="btn btn-secondary btn-sm" data-exam-mcq="add">Add option</button>` : ''}
    </div>`;
}

/**
 * Wire the MCQ part.
 * @param {HTMLElement} root
 * @param {{update: (fn: (q: object) => object|void, options?: {structure?: boolean}) => void}} options
 * @returns {() => void}
 */
export function bindMcqFields(root, { update }) {
  const structural = (fn) => update((q) => ({ ...q, mcq: fn(q.mcq) }), { structure: true });
  const offs = [
    on(root, 'input', '[data-exam-mcq="option"]', (event, input) => update((q) => {
      q.mcq.options[Number(input.dataset.index)] = input.value;
    })),
    on(root, 'change', '[data-exam-mcq="correct"]', (event, input) => structural((mcq) => toggleCorrect(mcq, Number(input.dataset.index), input.checked))),
    on(root, 'change', '[data-exam-mcq="multi"]', (event, input) => structural((mcq) => setMultiSelect(mcq, input.checked))),
    on(root, 'change', '[data-exam-mcq="partial"]', (event, input) => structural((mcq) => ({ ...mcq, partialCredit: input.checked }))),
    on(root, 'click', '[data-exam-mcq="add"]', () => structural((mcq) => ({ ...mcq, options: [...mcq.options, ''] }))),
    on(root, 'click', '[data-exam-mcq="remove"]', (event, button) => structural((mcq) => removeOption(mcq, Number(button.dataset.index)))),
  ];
  return () => offs.forEach((off) => off());
}
