/**
 * Answering a MongoDB or SQL question (view): inspect the datasets, write the
 * query, run it to see the rows, check it against the hidden expected answer
 * (not recorded) and submit it for grading. The answer state and actions live
 * in the QueryAnswer presenter (presenters/answer-actions.js).
 */
import { html, on, render } from '../../../../core/dom.js';
import { createCodeEditor } from '../../../../ui/code-editor.js';
import { toastError } from '../../../../ui/toast.js';
import { QUERY_PLACEHOLDER } from '../../model/questions.js';
import { QueryAnswer } from '../../presenters/answer-actions.js';
import { schemaMarkup } from '../shared/dataset-schema.js';
import { openModal } from '../shared/modal.js';
import { loading, withBusy } from '../shared/ui.js';
import { gradeResult, outcomeMarkup } from './result-panel.js';

/** The answer area of a query question. */
export function queryRunnerMarkup(q, { sql, datasetIds }) {
  return html`
    <div class="exam-query-run">
      <div class="exam-code-toolbar">
        <span class="field-label">${sql ? 'Tables' : 'Collections'}</span>
        ${datasetIds.map((id, i) => html`<button type="button" class="btn btn-ghost btn-sm" data-exam-qr="schema" data-id="${id}">Dataset ${i + 1}</button>`)}
        <span class="exam-grow"></span>
        <span class="muted exam-small">${q.query?.orderSensitive ? 'Row order matters.' : 'Row order does not matter.'}</span>
      </div>
      <div class="exam-code-editor" data-exam-qr="editor" data-exam-editor></div>
      <p class="field-hint">For example: <span class="mono">${QUERY_PLACEHOLDER[q.type]}</span></p>
      <div class="exam-run-actions">
        <button type="button" class="btn btn-secondary" data-exam-qr="run" data-rate-limited title="Ctrl+Enter">Run query</button>
        <button type="button" class="btn btn-ghost" data-exam-qr="check" data-rate-limited title="Compare with the expected answer without recording a submission">Check</button>
        <button type="button" class="btn btn-primary" data-exam-qr="submit" data-rate-limited>Submit</button>
      </div>
      <div data-exam-qr="progress"></div>
      <div class="exam-run-output" data-exam-qr="output" aria-live="polite"></div>
    </div>`;
}

/**
 * @param {HTMLElement} host
 * @param {{q: object, book: object, work: object, changed: (q: object) => void, setEditor: (editor: object|null) => void}} options
 * @returns {() => void}
 */
export function mountQueryRunner(host, { q, book, work, changed, setEditor }) {
  const answer = new QueryAnswer({ q, book, work, changed });
  render(host, queryRunnerMarkup(q, answer));
  const $ = (name) => host.querySelector(`[data-exam-qr="${name}"]`);
  const output = $('output');
  if (answer.lastGrade) output.innerHTML = gradeResult(answer.lastGrade);

  const editor = createCodeEditor($('editor'), {
    language: answer.sql ? 'sql' : 'mongodb', value: answer.queryText,
    onChange: (value) => answer.setQuery(value),
    extraKeys: { 'Ctrl-Enter': () => $('run').click(), 'Cmd-Enter': () => $('run').click() },
  });
  setEditor(editor);

  const act = (button, label, task) => withBusy(button, async () => {
    const markup = outcomeMarkup(await task());
    if (markup && host.isConnected) output.innerHTML = markup;
  }, label);

  const showSchema = async (button) => {
    const id = button.dataset.id;
    const view = openModal({ title: answer.datasetTitle(id), wide: true, body: loading('Reading the dataset…') });
    try {
      const schema = await answer.schema(id);
      button.textContent = schema.collection || schema.name;
      if (view.root.isConnected) view.root.querySelector('.exam-modal-body').innerHTML = schemaMarkup(schema);
    } catch (error) {
      view.close();
      toastError(error);
    }
  };

  const offs = [
    on(host, 'click', '[data-exam-qr="schema"]', (event, button) => showSchema(button)),
    on(host, 'click', '[data-exam-qr="run"]', (event, button) => act(button, 'Running…', () => answer.run())),
    on(host, 'click', '[data-exam-qr="check"]', (event, button) => act(button, 'Checking…', () => answer.check($('progress')))),
    on(host, 'click', '[data-exam-qr="submit"]', (event, button) => act(button, 'Submitting…', () => answer.submit($('progress')))),
  ];
  return () => {
    offs.forEach((off) => off());
    setEditor(null);
    editor.destroy();
  };
}
