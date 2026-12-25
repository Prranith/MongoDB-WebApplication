/** A read-only paper with answer keys (offline archive viewer). */
import { html } from '../../../../core/dom.js';
import { LANGUAGE_LABELS, questionKind } from '../../model/question-kinds.js';
import { questionText } from './question-body.js';
import { typeChip } from './ui.js';

function mcqPart(q) {
  const correct = new Set(q.mcq.correctOptions);
  return html`<ol class="exam-sub-options">${q.mcq.options.map((text, i) => html`
    <li class="${correct.has(i) ? 'is-correct' : ''}"><span>${String.fromCharCode(65 + i)}. ${text}</span>${correct.has(i) ? html`<span class="exam-small exam-pass-text">correct</span>` : ''}</li>`)}</ol>
    <p class="muted exam-small">${q.mcq.multiSelect ? `Multiple answers${q.mcq.partialCredit ? ', partial credit' : ''}` : 'Single answer'}</p>`;
}

function codingPart(q) {
  const c = q.coding;
  const editorial = c.allowedLanguages.find((lang) => c.templates[lang]?.editorialCode?.trim());
  return html`<p class="muted exam-small">${c.allowedLanguages.map((l) => LANGUAGE_LABELS[l] ?? l).join(', ')} · ${c.templateType === 'solve_function' ? 'function template' : 'full program'} · ${c.testCases.length} test case(s), ${c.testCases.filter((t) => t.isSample).length} sample</p>
    <details><summary>Test cases</summary>${c.testCases.map((t, i) => html`
      <div class="exam-sample"><span class="exam-io-label">Case ${i + 1}${t.isSample ? ' (sample)' : ''}</span>
        <div class="exam-case-grid"><pre class="exam-code">${t.input || ' '}</pre><pre class="exam-code">${t.expectedOutput || ' '}</pre></div></div>`)}</details>
    ${editorial ? html`<details><summary>Editorial (${LANGUAGE_LABELS[editorial] ?? editorial})</summary><pre class="exam-code">${c.templates[editorial].editorialCode}</pre></details>` : ''}`;
}

function queryPart(q, datasets) {
  const names = q.query.datasetIds.map((id) => datasets.find((d) => d.datasetId === id)?.name ?? id);
  return html`<p class="muted exam-small">Datasets: ${names.join(', ') || 'none'} · ${q.query.orderSensitive ? 'order matters' : 'any order'}</p>
    <pre class="exam-code">${q.query.expectedQuery}</pre>`;
}

/** The answer-key part per question kind (QuestionKind.id). */
const PARTS = Object.freeze({ mcq: mcqPart, coding: codingPart, query: queryPart });

/**
 * @param {object[]} questions  mentor-shaped questions
 * @param {object[]} datasets
 */
export function paperView(questions, datasets = []) {
  if (!questions.length) return html`<p class="muted">The paper had no questions.</p>`;
  return html`<ol class="exam-sub-list">${questions.map((q, index) => html`
    <li class="exam-sub-item">
      <div class="exam-sub-head"><span class="exam-sub-num">Q${index + 1}</span>${typeChip(q.type)}
        <span class="exam-sub-title">${q.title}</span><span class="muted exam-small">${q.marks} marks</span></div>
      <div class="exam-md">${questionText(q)}</div>
      ${PARTS[questionKind(q.type).id](q, datasets)}
    </li>`)}</ol>`;
}
