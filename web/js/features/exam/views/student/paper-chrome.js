/** The exam paper's frame: top bar, question navigator, question header and the fullscreen gate. */
import { html } from '../../../../core/dom.js';
import { formatRoomId } from '../../../../contracts/room-ids.js';
import { questionSnippet } from '../../model/questions.js';
import { DEFAULT_RATIO, MAX_RATIO, MIN_RATIO } from '../../model/split.js';
import { formatClock, timeTone } from '../../model/time.js';
import { looseImages, questionText } from '../shared/question-body.js';
import { typeChip } from '../shared/ui.js';

const SAVE_TEXT = { pending: 'Saving soon…', saving: 'Saving…', saved: 'Saved', error: 'Not saved — retrying on next change' };

export function paperFrame(exam) {
  return html`
    <div class="exam-paper">
      <header class="exam-paper-bar">
        <div class="exam-paper-id">
          <strong class="exam-paper-title">${exam.title}</strong>
          <span class="mono muted exam-small">${exam.displayRoomId || formatRoomId(exam.roomId)}</span>
        </div>
        <span class="exam-paper-progress" data-exam-paper="progress"></span>
        <span class="exam-save" data-exam-paper="save" aria-live="polite"></span>
        <span class="exam-timer mono" data-exam-paper="timer" aria-label="Time left" hidden></span>
        <button type="button" class="btn btn-primary btn-sm" data-exam-paper="finish">Finish exam</button>
      </header>
      <div class="exam-paper-body">
        <nav class="exam-qnav" aria-label="Questions" data-exam-paper="nav"></nav>
        <main class="exam-paper-main" data-exam-paper="main"></main>
      </div>
      <div class="exam-gate-overlay" data-exam-paper="gate" hidden></div>
    </div>`;
}

/** Question buttons with their status dots. */
export function navMarkup(questions, book, current) {
  return html`${questions.map((q, index) => html`
    <button type="button" class="exam-qnav-item ${index === current ? 'is-active' : ''}" data-exam-paper="go" data-index="${index}"
            aria-current="${index === current ? 'step' : 'false'}" title="${questionSnippet(q, 80)}">
      <span class="exam-qdot exam-qdot-${book.status(q)}" aria-hidden="true"></span>
      <span class="exam-q-num">Q${index + 1}</span>${typeChip(q.type)}
      <span class="muted exam-small">${q.marks}m</span>
    </button>`)}
    <div class="exam-qnav-legend muted exam-small">
      <span><span class="exam-qdot exam-qdot-unattempted"></span> not started</span>
      <span><span class="exam-qdot exam-qdot-draft"></span> draft</span>
      <span><span class="exam-qdot exam-qdot-submitted"></span> submitted</span>
    </div>`;
}

/** The draggable, focusable separator between the question and the answer (see split-pane.js). */
export function splitHandle() {
  return html`<div class="exam-split-handle" data-exam-split role="separator" tabindex="0" aria-orientation="vertical"
    aria-label="Resize the question and answer panes" aria-valuemin="${Math.round(MIN_RATIO * 100)}"
    aria-valuemax="${Math.round(MAX_RATIO * 100)}" aria-valuenow="${Math.round(DEFAULT_RATIO * 100)}"
    title="Drag, or focus and use the arrow keys, to resize. Double-click or Enter resets."></div>`;
}

/** The question pane plus a slot for the answer area (split by a resizable separator for code and queries). */
export function questionMarkup(q, index, total) {
  const wide = q.type !== 'mcq';
  return html`
    <div class="exam-q-layout ${wide ? 'is-split' : ''}">
      <section class="exam-question">
        <header class="exam-question-head">
          <span class="exam-q-num">Question ${index + 1} of ${total}</span>${typeChip(q.type)}
          <span class="muted">${q.marks} mark${q.marks === 1 ? '' : 's'}</span>
        </header>
        ${q.title ? html`<h2 class="exam-question-title">${q.title}</h2>` : ''}
        <div class="exam-md">${questionText(q)}</div>
        ${looseImages(q)}
      </section>
      ${wide ? splitHandle() : ''}
      <section class="exam-answer" data-exam-paper="runner"></section>
    </div>
    <footer class="exam-paper-foot">
      <button type="button" class="btn btn-secondary btn-sm" data-exam-paper="prev" ${index === 0 ? 'disabled' : ''}>← Previous</button>
      <button type="button" class="btn btn-secondary btn-sm" data-exam-paper="next" ${index === total - 1 ? 'disabled' : ''}>Next →</button>
    </footer>`;
}

export function saveText(state) {
  return SAVE_TEXT[state] ?? '';
}

export function timerState(seconds) {
  return { text: seconds === null ? '' : formatClock(seconds), tone: timeTone(seconds) };
}

/** The fullscreen gate (shown while fullscreen is required but off). */
export function gateMarkup(counts) {
  const used = counts?.fullscreenExits ?? 0;
  const limit = counts?.limits?.fullscreenExits ?? null;
  return html`
    <div class="exam-gate-box" role="alertdialog" aria-modal="true" aria-labelledby="exam-gate-title">
      <h2 id="exam-gate-title">Fullscreen required</h2>
      <p>This exam must be taken in fullscreen. Leaving fullscreen or switching tabs is recorded${limit ? html` (<strong>${used} of ${limit}</strong> used)` : ''}; at the limit you are removed from the exam.</p>
      <button type="button" class="btn btn-primary btn-lg" data-exam-paper="fullscreen">Enter fullscreen</button>
    </div>`;
}
