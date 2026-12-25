/** Question text and query results, rendered safely. */
import { html, raw } from '../../../../core/dom.js';
import { mediaMap, renderMarkdown } from '../../model/markdown.js';
import { queryResultView, querySummary } from '../../model/run-results.js';

/** The question's text as a trusted fragment (Markdown subset with its images). */
export function questionText(question) {
  const markup = renderMarkdown(question?.text ?? '', { media: mediaMap(question) });
  return raw(markup || '<p class="muted">No description.</p>');
}

/** Images attached to the question but not placed in its text (trusted fragment). */
export function looseImages(question) {
  const text = String(question?.text ?? '');
  const loose = (question?.media ?? []).filter((m) => m?.id && !text.includes(`[media:${m.id}]`));
  return (loose.length ? html`<div class="exam-q-images">${loose.map((m) => html`
    <img class="exam-md-img" src="${m.url || `/api/v1/media/${encodeURIComponent(m.id)}`}" alt="${m.name || 'Question image'}" loading="lazy">`)}</div>` : '');
}

const cellText = (value) => {
  if (value === null || value === undefined) return 'NULL';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
};

const rowCells = (row, columns) => (Array.isArray(row) ? row : columns.map((c) => row?.[c]));

/**
 * A query result (trusted fragment): an SQL table or Mongo documents.
 * @param {object} result  POST /queries response or an answer-key preview
 */
export function queryResult(result) {
  const view = queryResultView(result);
  const summary = html`<div class="exam-result-summary muted">${querySummary(view)}</div>`;
  if (view.kind === 'table') {
    if (!view.columns.length) return html`${summary}<p class="muted">The statement returned no columns.</p>`;
    return html`${summary}
      <div class="exam-table-wrap"><table class="table exam-result-table">
        <thead><tr>${view.columns.map((c) => html`<th>${c}</th>`)}</tr></thead>
        <tbody>${view.rows.map((row) => html`<tr>${(rowCells(row, view.columns)).map((v) => html`<td class="${v === null || v === undefined ? 'muted' : ''}">${cellText(v)}</td>`)}</tr>`)}</tbody>
      </table></div>`;
  }
  if (!view.documents.length) return html`${summary}<p class="muted">No documents.</p>`;
  return html`${summary}<pre class="exam-code exam-docs">${view.documents.map((d) => JSON.stringify(d, null, 2)).join('\n')}</pre>`;
}
