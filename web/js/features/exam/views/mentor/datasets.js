/**
 * The exam's datasets dialog (view of DatasetManager,
 * presenters/dataset-manager.js, MVP): the tables / collections query
 * questions run on. Upload JSON or CSV, inspect the inferred schema and
 * sample rows, delete. This file renders and wires events.
 */
import { html, on } from '../../../../core/dom.js';
import { pickFiles } from '../../../../ui/files.js';
import { formatWhen } from '../../model/time.js';
import { DatasetManager } from '../../presenters/dataset-manager.js';
import { openModal } from '../shared/modal.js';
import { schemaMarkup } from '../shared/dataset-schema.js';
import { loading, withBusy } from '../shared/ui.js';
import { browserUi } from '../shared/ui-port.js';

function listMarkup(datasets, readOnly) {
  if (!datasets.length) return html`<p class="muted">No datasets yet.</p>`;
  return html`<table class="table exam-datasets">
    <thead><tr><th>Name</th><th>Use in queries as</th><th>Rows</th><th>Added</th><th></th></tr></thead>
    <tbody>${datasets.map((d) => html`<tr>
      <td>${d.name}</td><td class="mono">${d.collection || d.name}</td><td>${d.docCount ?? 0}</td>
      <td class="muted exam-small">${d.createdAt ? formatWhen(d.createdAt) : ''}</td>
      <td class="exam-row-actions">
        <button type="button" class="btn btn-ghost btn-sm" data-exam-ds="schema" data-id="${d.datasetId}">Schema</button>
        ${readOnly ? '' : html`<button type="button" class="btn btn-ghost btn-sm" data-exam-ds="delete" data-id="${d.datasetId}">Delete</button>`}
      </td></tr>`)}</tbody>
  </table>`;
}

/**
 * Open the datasets dialog.
 * @param {import('../../app.js').ExamApp} app
 * @param {{roomId: string, datasets: object[], readOnly: boolean, onChange: (datasets: object[]) => void}} options
 */
export function openDatasets(app, { roomId, datasets, readOnly, onChange }) {
  const manager = new DatasetManager({ exams: app.exams, roomId, datasets, ui: browserUi, onChange });
  openModal({
    title: 'Datasets', wide: true,
    body: html`
      <p class="field-hint">Upload a JSON array of objects or a CSV file with a header row. Names become table / collection names (letters, digits, _).</p>
      <div data-exam-ds="list"></div>
      ${readOnly ? '' : html`<button type="button" class="btn btn-primary btn-sm" data-exam-ds="upload">Upload dataset…</button>`}`,
    onMount(root) {
      const list = root.querySelector('[data-exam-ds="list"]');
      const paint = () => { list.innerHTML = listMarkup(manager.datasets, readOnly); };
      const offState = manager.state.subscribe(paint);
      const offs = [
        on(root, 'click', '[data-exam-ds="upload"]', (event, button) => withBusy(button, async () => {
          const [file] = await pickFiles({ accept: '.json,.csv,application/json,text/csv' });
          await manager.upload(file);
        }, 'Uploading…')),
        on(root, 'click', '[data-exam-ds="delete"]', (event, button) => manager.remove(button.dataset.id)),
        on(root, 'click', '[data-exam-ds="schema"]', (event, button) => showSchema(manager, button.dataset.id)),
      ];
      paint();
      return () => {
        offState();
        offs.forEach((off) => off());
      };
    },
  });
}

/** Open a second dialog with the dataset's schema and sample rows. */
async function showSchema(manager, id) {
  const view = openModal({ title: manager.find(id)?.name ?? 'Schema', wide: true, body: loading('Reading the schema…') });
  try {
    const result = await manager.schema(id);
    if (view.root.isConnected) view.root.querySelector('.exam-modal-body').innerHTML = schemaMarkup(result);
  } catch (error) {
    view.close();
    browserUi.toastError(error);
  }
}
