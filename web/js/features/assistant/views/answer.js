/**
 * Markup of the assistant conversation area (pure view functions): empty
 * state, thinking, error and the review answer with line notes and the
 * suggested change as a diff. No DOM access; the panel renders the result.
 */
import { html, raw } from '../../../core/dom.js';
import { diffStats, lineDiff, withContext } from '../domain/diff.js';
import { hasCorrection } from '../domain/review.js';

export const emptyMarkup = () => html`<div class="assistant-empty">
    <p>Ask for a review, an explanation or a safe correction of the active file.</p>
    <p class="assistant-muted">The whole file is sent with your request. Sign-in is required.</p>
  </div>`;

export const busyMarkup = (instruction) => html`
    <div class="assistant-user">${instruction}</div>
    <div class="assistant-thinking"><span></span><span></span><span></span> Thinking…</div>`;

export const errorMarkup = (instruction, message) => html`
    ${instruction ? html`<div class="assistant-user">${instruction}</div>` : ''}
    <div class="assistant-error" role="alert"><strong>Assistant unavailable</strong><p>${message}</p></div>`;

/**
 * @param {import('../app/presenter.js').ReviewModel} review
 * @param {(markdown: string) => string} toHtml  markdown to sanitised HTML
 */
export function reviewMarkup(review, toHtml) {
  const { data, original, general, markers, instruction, applied } = review;
  const correction = hasCorrection(original, data.correctedCode);
  return html`
      <div class="assistant-user">${instruction}</div>
      <article class="assistant-answer">
        <div class="assistant-summary"><span class="assistant-check" aria-hidden="true">✓</span><strong>${data.summary || 'Review complete'}</strong></div>
        <div class="assistant-markdown">${raw(toHtml(data.suggestion || 'No additional suggestion.'))}</div>
        ${markers.length ? html`<p class="assistant-label">Line notes</p>
          <ul class="assistant-notes">${markers.map((m) => html`<li><button type="button" data-line="${m.line}" title="Go to line ${m.line}"><span class="assistant-line">L${m.line}</span>${m.message}</button></li>`)}</ul>` : ''}
        ${general.length ? html`<ul class="assistant-notes is-general">${general.map((note) => html`<li>${note}</li>`)}</ul>` : ''}
        ${correction ? fixMarkup(original, data.correctedCode, applied) : ''}
        ${data.provider ? html`<p class="assistant-provider">Answered by ${data.provider}</p>` : ''}
      </article>`;
}

/** The suggested change: +/− counts, Apply or Undo, and the diff (or a note when too large). */
function fixMarkup(original, corrected, applied) {
  const rows = lineDiff(original, corrected);
  const stats = rows ? diffStats(rows) : null;
  return html`<div class="assistant-fix">
          <div class="assistant-fix-head">
            <strong>Suggested change</strong>
            ${stats ? html`<span class="assistant-muted">+${stats.added} −${stats.removed}</span>` : ''}
            <span class="assistant-spacer"></span>
            ${applied
              ? html`<span class="assistant-applied">Applied</span><button type="button" class="btn btn-ghost btn-sm" data-ai="undo">Undo</button>`
              : html`<button type="button" class="btn btn-primary btn-sm" data-ai="apply">Apply to file</button>`}
          </div>
          ${rows ? diffMarkup(rows)
            : html`<p class="assistant-muted">The file is too large to preview the change. Apply it and use Undo if needed.</p>`}
        </div>`;
}

const SIGNS = { add: '+', del: '−' };

const diffMarkup = (rows) => html`<pre class="assistant-diff">${withContext(rows).map((row) => (row.type === 'skip'
  ? html`<span class="assistant-diff-skip">⋯ ${row.count} unchanged ${row.count === 1 ? 'line' : 'lines'}</span>\n`
  : html`<span class="assistant-diff-row is-${row.type}"><span class="assistant-diff-sign">${SIGNS[row.type] ?? ' '}</span>${row.text}</span>\n`))}</pre>`;
