/** Markup for run, check and grade results in the student's console. */
import { html } from '../../../../core/dom.js';
import { formatDuration } from '../../../../core/dom.js';
import { customRunView, gradeView, sampleRunView } from '../../model/run-results.js';
import { queryResult } from '../shared/question-body.js';

const block = (label, text, tone = '') => html`
  <div class="exam-io"><span class="exam-io-label">${label}</span><pre class="exam-code ${tone}">${text === '' ? ' ' : text}</pre></div>`;

function caseMarkup(c) {
  return html`<details class="exam-case-result ${c.passed ? 'is-pass' : 'is-fail'}" ${c.passed ? '' : 'open'}>
    <summary><span class="exam-case-dot" aria-hidden="true"></span>${c.label}<span class="exam-case-word">${c.word}</span>
      ${c.hidden && !c.revealed ? html`<span class="muted exam-small">hidden</span>` : ''}${c.revealed ? html`<span class="exam-chip exam-chip-waiting">revealed</span>` : ''}</summary>
    ${c.input !== null && c.input !== undefined ? block('Input', c.input) : ''}
    ${c.expected !== null && c.expected !== undefined ? block('Expected', c.expected) : ''}
    ${c.stdout !== null && c.stdout !== undefined ? block('Your output', c.stdout) : ''}
    ${c.stderr ? block('Errors', c.stderr, 'exam-code-error') : ''}
  </details>`;
}

/** Run on sample cases. */
export function samplesResult(result) {
  const view = sampleRunView(result);
  const all = view.total > 0 && view.passed === view.total;
  return html`<div class="exam-result">
    <div class="exam-result-head"><span class="exam-verdict exam-verdict-${all ? 'pass' : 'fail'}">${view.passed} / ${view.total} sample cases match</span>
      <span class="muted exam-small">Run checks samples only; Submit grades all cases.</span></div>
    ${view.cases.map(caseMarkup)}
    ${view.plain ? html`<div class="exam-result-head muted">Program output (${view.plain.statusLabel})</div>${block('stdout', view.plain.stdout)}${view.plain.stderr ? block('stderr', view.plain.stderr, 'exam-code-error') : ''}` : ''}
  </div>`;
}

/** Run with custom input, compared with the reference solution when there is one. */
export function customResult(result) {
  const view = customRunView(result);
  return html`<div class="exam-result">
    <div class="exam-result-head"><span class="exam-verdict exam-verdict-${view.verdict.tone}">${view.verdict.label}</span>
      ${view.durationMs ? html`<span class="muted exam-small">${formatDuration(view.durationMs)}</span>` : ''}</div>
    ${block('Your output', view.stdout)}
    ${view.stderr ? block('Errors', view.stderr, 'exam-code-error') : ''}
    ${view.expected !== null ? block('Reference output', view.expected) : ''}
  </div>`;
}

/** A graded submission or a dry run ("Check"). */
export function gradeResult(result) {
  const view = gradeView(result);
  return html`<div class="exam-result">
    <div class="exam-result-head">
      <span class="exam-verdict exam-verdict-${view.verdict.tone}">${view.verdict.label}</span>
      ${view.dryRun ? html`<span class="exam-chip exam-chip-waiting">Check only — not recorded</span>`
        : html`<span class="exam-score">${view.score} / ${view.maxScore}</span>`}
      ${view.total ? html`<span class="muted exam-small">${view.passed} / ${view.total} cases</span>` : ''}
      ${view.runtimeMs ? html`<span class="muted exam-small">${formatDuration(view.runtimeMs)}</span>` : ''}
    </div>
    ${view.error ? block('Error', view.error, 'exam-code-error') : ''}
    ${view.cases.map(caseMarkup)}
    ${view.revealsLeft !== null && view.cases.some((c) => c.hidden) ? html`<p class="muted exam-small">Hidden-case reveals left for this question: ${view.revealsLeft}</p>` : ''}
  </div>`;
}

/** An error in the console. */
export const errorResult = (message) => html`<div class="exam-result"><p class="exam-error-text">${message}</p></div>`;

/** Markup per outcome kind of an answer action (presenters/answer-actions.js). */
const OUTCOMES = Object.freeze({
  error: errorResult,
  grade: gradeResult,
  samples: samplesResult,
  custom: customResult,
  query: queryResult,
});

/** The markup of an answer action's outcome; '' for none (the failure was already reported). */
export const outcomeMarkup = (outcome) => (outcome ? OUTCOMES[outcome.kind](outcome.value) : '');
