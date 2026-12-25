/**
 * MongoDB / SQL query questions: which datasets the query runs on, the
 * expected query, whether row order matters, and the frozen answer key that
 * grading compares against (recomputed by the server when the query changes).
 */
import { html, on } from '../../../../../core/dom.js';
import { createCodeEditor } from '../../../../../ui/code-editor.js';
import { toast, toastError } from '../../../../../ui/toast.js';
import { formatWhen } from '../../../model/time.js';
import { openModal } from '../../shared/modal.js';
import { queryResult } from '../../shared/question-body.js';
import { withBusy } from '../../shared/ui.js';

function keyStatus(answerKey) {
  if (answerKey?.frozen) {
    return html`<span class="exam-chip exam-chip-done">Answer key frozen</span>
      <span class="muted exam-small">${answerKey.count ?? 0} result(s)${answerKey.frozenAt ? ` · ${formatWhen(answerKey.frozenAt)}` : ''}</span>`;
  }
  return html`<span class="exam-chip exam-chip-waiting">Not frozen</span><span class="muted exam-small">Students score 0 until the expected answer is frozen.</span>`;
}

/** Freeze the expected answer (saving the paper first) and show the new key. */
function freezeKey(button, { question, update, preparation, roomId, flush, paintKey }) {
  return withBusy(button, async () => {
    const q = question();
    if (!q.query.datasetIds.length) return toast('Choose at least one dataset first.', { kind: 'warning' });
    if (!q.query.expectedQuery.trim()) return toast('Write the expected query first.', { kind: 'warning' });
    try {
      await flush();
      const key = await preparation.freezeAnswerKey(roomId, q.id);
      update((current) => { current.query.answerKey = { frozen: true, count: key.count, frozenAt: key.frozenAt }; });
      paintKey();
      toast(`Answer key frozen: ${key.count ?? 0} result(s).`, { kind: 'success' });
    } catch (error) {
      toastError(error);
    }
  }, 'Freezing…');
}

/** Show the frozen expected answer in a modal. */
function previewKey(button, { question, preparation, roomId }) {
  return withBusy(button, async () => {
    try {
      const key = await preparation.previewAnswerKey(roomId, question().id);
      openModal({ title: 'Expected answer', wide: true, body: html`<pre class="exam-code">${key.query}</pre>${queryResult({ ...key, documents: key.preview, rows: key.preview })}` });
    } catch (error) {
      toastError(error);
    }
  });
}

/** The query part of the editor. */
export function queryFields(q, { readOnly, datasets }) {
  const chosen = new Set(q.query.datasetIds);
  const disabled = readOnly ? 'disabled' : '';
  const sql = q.type === 'sql_query';
  return html`
    <div class="exam-query">
      <div class="field">
        <div class="exam-q-text-head">
          <span class="field-label">Datasets ${sql ? '(tables)' : '(collections)'}</span>
          ${readOnly ? '' : html`<button type="button" class="btn btn-ghost btn-sm" data-exam-query="datasets">Manage datasets…</button>`}
        </div>
        ${datasets.length ? html`<div class="exam-dataset-picks">${datasets.map((d) => html`
          <label class="exam-lang-toggle ${chosen.has(d.datasetId) ? 'is-on' : ''}">
            <input type="checkbox" data-exam-query="dataset" value="${d.datasetId}" ${chosen.has(d.datasetId) ? 'checked' : ''} ${disabled}>
            ${d.name} <span class="muted exam-small">${d.docCount ?? 0} rows · <span class="mono">${d.collection || d.name}</span></span>
          </label>`)}</div>`
        : html`<p class="muted">No datasets yet. Upload a JSON or CSV file under “Manage datasets”.</p>`}
      </div>
      <div class="field">
        <span class="field-label">Expected query</span>
        <div class="exam-code-editor exam-code-editor-short" data-exam-query="editor" data-exam-editor></div>
      </div>
      <label class="checkbox"><input type="checkbox" data-exam-query="order" ${q.query.orderSensitive ? 'checked' : ''} ${disabled}> Row order matters</label>
      <div class="exam-answer-key">
        <span data-exam-query="key">${keyStatus(q.query.answerKey)}</span>
        ${readOnly ? '' : html`<button type="button" class="btn btn-secondary btn-sm" data-exam-query="freeze">Freeze answer key</button>`}
        <button type="button" class="btn btn-ghost btn-sm" data-exam-query="preview" ${q.query.answerKey?.frozen ? '' : 'disabled'}>Preview answer</button>
      </div>
    </div>`;
}

/**
 * Wire the query part.
 * @param {HTMLElement} root
 * @param {{question: () => object, update: Function, readOnly: boolean, app: object, roomId: string,
 *          flush: () => Promise<unknown>, openDatasets: () => void}} options
 * @returns {() => void}
 */
export function bindQueryFields(root, { question, update, readOnly, app, roomId, flush, openDatasets }) {
  const q0 = question();
  const editor = createCodeEditor(root.querySelector('[data-exam-query="editor"]'), {
    language: q0.type === 'sql_query' ? 'sql' : 'mongodb', value: q0.query.expectedQuery, readOnly,
    onChange: (value) => {
      update((q) => { q.query.expectedQuery = value; q.query.answerKey = null; });
      paintKey();
    },
  });
  const paintKey = () => {
    const key = question().query.answerKey;
    root.querySelector('[data-exam-query="key"]').innerHTML = keyStatus(key);
    const preview = root.querySelector('[data-exam-query="preview"]');
    if (preview) preview.disabled = !key?.frozen;
  };

  const preparation = app.preparation;
  const freeze = (button) => freezeKey(button, { question, update, preparation, roomId, flush, paintKey });
  const preview = (button) => previewKey(button, { question, preparation, roomId });

  const offs = [
    on(root, 'change', '[data-exam-query="dataset"]', (event, input) => {
      update((q) => {
        const ids = new Set(q.query.datasetIds);
        if (input.checked) ids.add(input.value); else ids.delete(input.value);
        return { ...q, query: { ...q.query, datasetIds: [...ids], answerKey: null } };
      }, { structure: true });
    }),
    on(root, 'change', '[data-exam-query="order"]', (event, input) => update((q) => { q.query.orderSensitive = input.checked; })),
    on(root, 'click', '[data-exam-query="freeze"]', (event, button) => freeze(button)),
    on(root, 'click', '[data-exam-query="preview"]', (event, button) => preview(button)),
    on(root, 'click', '[data-exam-query="datasets"]', () => openDatasets()),
  ];
  return () => {
    offs.forEach((off) => off());
    editor.destroy();
  };
}
