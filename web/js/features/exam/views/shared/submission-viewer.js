/**
 * A participant's answers, question by question, in a modal (mentor results,
 * live monitor and the offline archive viewer).
 */
import { html } from '../../../../core/dom.js';
import { toastError } from '../../../../ui/toast.js';
import { LANGUAGE_LABELS, questionKind } from '../../model/question-kinds.js';
import { questionSnippet } from '../../model/questions.js';
import { verdictInfo } from '../../model/run-results.js';
import { formatWhen } from '../../model/time.js';
import { openModal } from './modal.js';
import { loading, typeChip } from './ui.js';

function mcqAnswer(question, answer) {
  const options = question?.mcq?.options ?? [];
  const chosen = new Set(answer.selectedOptions ?? []);
  const correct = new Set(question?.mcq?.correctOptions ?? []);
  if (!options.length) return html`<p>Chose option(s) ${[...chosen].map((i) => i + 1).join(', ') || 'none'}</p>`;
  return html`<ul class="exam-sub-options">${options.map((text, i) => html`
    <li class="${chosen.has(i) ? 'is-chosen' : ''} ${correct.has(i) ? 'is-correct' : ''}">
      <span class="exam-sub-mark" aria-hidden="true">${chosen.has(i) ? '●' : '○'}</span>
      <span>${String.fromCharCode(65 + i)}. ${text}</span>
      ${correct.has(i) ? html`<span class="exam-small exam-pass-text">correct</span>` : ''}
    </li>`)}</ul>`;
}

const codingAnswer = (_, answer) => html`<div class="exam-small muted">${LANGUAGE_LABELS[answer.language] ?? answer.language ?? ''}</div>
  <pre class="exam-code">${answer.code || '(empty)'}</pre>`;

const queryAnswer = (_, answer) => html`<pre class="exam-code">${answer.query || '(empty)'}</pre>`;

/** The submitted answer per question kind (QuestionKind.id). */
const ANSWERS = Object.freeze({ mcq: mcqAnswer, coding: codingAnswer, query: queryAnswer });

function answerBody(question, record) {
  const type = record?.questionType === 'mcq' || question?.type === 'mcq' ? 'mcq' : record?.questionType ?? question?.type;
  return ANSWERS[questionKind(type).id](question, record?.answer ?? {});
}

function gradeLine(record) {
  const graded = record?.graded;
  if (!graded) return html`<span class="exam-chip exam-chip-waiting">${record?.draftSavedAt ? 'Draft only' : 'Not graded'}</span>`;
  const verdict = verdictInfo(graded.verdict);
  return html`<span class="exam-verdict exam-verdict-${verdict.tone}">${verdict.label}</span>
    <span class="exam-score">${graded.score ?? 0} / ${graded.maxScore ?? 0}</span>
    ${graded.total ? html`<span class="muted exam-small">${graded.passed ?? 0}/${graded.total} cases</span>` : ''}
    ${graded.error ? html`<pre class="exam-code exam-code-error">${graded.error}</pre>` : ''}`;
}

/**
 * The answers markup.
 * @param {object[]} questions  paper (mentor shape, for option text and order)
 * @param {object[]} records    submission records
 */
export function submissionsMarkup(questions, records) {
  const byId = new Map(records.map((r) => [r.questionId, r]));
  if (!questions.length && !records.length) return html`<p class="muted">No answers.</p>`;
  const ordered = questions.length ? questions : records.map((r) => ({ id: r.questionId, type: r.questionType }));
  return html`<ol class="exam-sub-list">${ordered.map((q, index) => {
    const record = byId.get(q.id);
    return html`<li class="exam-sub-item">
      <div class="exam-sub-head">
        <span class="exam-sub-num">Q${index + 1}</span>${typeChip(q.type)}
        <span class="exam-sub-title">${questionSnippet(q, 80)}</span>
      </div>
      ${record ? html`<div class="exam-sub-grade">${gradeLine(record)}</div>
        ${answerBody(q, record)}
        <div class="muted exam-small">${record.submittedAt ? `Submitted ${formatWhen(record.submittedAt)}` : ''}${record.draftSavedAt ? ` · draft saved ${formatWhen(record.draftSavedAt)}` : ''}</div>` : html`<p class="muted">Not attempted.</p>`}
    </li>`;
  })}</ol>`;
}

/**
 * Open the viewer for one participant.
 * @param {{row: object, questions: object[], load: () => Promise<object[]>}} options
 */
export function openSubmissions({ row, questions, load }) {
  const title = `${row.name || 'Participant'}${row.rollNo ? ` · ${row.rollNo}` : ''}`;
  openModal({
    title, wide: true,
    body: html`<div class="exam-sub-meta muted">Score ${row.score ?? 0} · answered ${row.answered ?? 0}${row.removed ? ' · removed' : row.finished ? ' · finished' : ''}</div>
      <div data-exam-sub-body>${loading('Loading answers…')}</div>`,
    onMount(root) {
      const slot = root.querySelector('[data-exam-sub-body]');
      let alive = true;
      load().then((records) => {
        if (alive) slot.innerHTML = submissionsMarkup(questions, records ?? []);
      }).catch((error) => {
        if (!alive) return;
        slot.innerHTML = html`<p class="exam-error-text">${error?.message || 'Could not load the answers.'}</p>`;
        toastError(error);
      });
      return () => { alive = false; };
    },
  });
}
