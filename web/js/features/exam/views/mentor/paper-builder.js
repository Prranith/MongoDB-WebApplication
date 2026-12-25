/**
 * The Paper tab (view of PaperBuilder, presenters/paper-builder.js): the
 * question list (add, select, reorder, delete with undo), the editor of the
 * selected question, save status, datasets, and paper import / export. The
 * view repaints from the PaperStore's events and the presenter's undo state
 * (Observer); selection and the paper rules are the presenter's.
 */
import { html, on, render } from '../../../../core/dom.js';
import { pickFiles } from '../../../../ui/files.js';
import { QUESTION_TYPES, questionSnippet } from '../../model/questions.js';
import { PaperBuilder } from '../../presenters/paper-builder.js';
import { exportPaper, importPaper } from '../../services/paper-transfer.js';
import { browserUi } from '../shared/ui-port.js';
import { typeChip, withBusy } from '../shared/ui.js';
import { openDatasets } from './datasets.js';
import { mountQuestionEditor } from './question-editor.js';

const frame = () => html`
  <div class="exam-builder">
    <aside class="exam-builder-side">
      <div class="exam-builder-status" data-exam-pb="status" aria-live="polite"></div>
      <ol class="exam-qlist" data-exam-pb="list"></ol>
      <div class="exam-undo" data-exam-pb="undo" hidden></div>
      <div class="exam-add" data-exam-pb="add"></div>
      <div class="exam-builder-tools">
        <button type="button" class="btn btn-ghost btn-sm" data-exam-pb="datasets">Datasets</button>
        <button type="button" class="btn btn-ghost btn-sm" data-exam-pb="import">Import paper…</button>
        <button type="button" class="btn btn-ghost btn-sm" data-exam-pb="export">Export paper</button>
      </div>
    </aside>
    <section class="exam-builder-main" data-exam-pb="editor"></section>
  </div>`;

const statusMarkup = ({ tone, text, error, summary }) => html`
  <span class="exam-save exam-save-${tone}">${text}</span>
  ${error ? html`<span class="exam-error-text exam-small">${error}</span><button type="button" class="btn btn-ghost btn-sm" data-exam-pb="retry">Retry</button>` : ''}
  <span class="muted exam-small">${summary}</span>`;

function listMarkup(questions, selected, readOnly) {
  if (!questions.length) return html`<li class="muted exam-qlist-empty">No questions yet.</li>`;
  return html`${questions.map((q, index) => html`
    <li class="exam-qitem ${q.id === selected ? 'is-active' : ''}">
      <button type="button" class="exam-qitem-main" data-exam-pb="select" data-id="${q.id}" aria-current="${q.id === selected}">
        <span class="exam-q-num">Q${index + 1}</span>${typeChip(q.type)}
        <span class="exam-qitem-text">${questionSnippet(q, 48)}</span>
        <span class="muted exam-small">${q.marks}m</span>
      </button>
      ${readOnly ? '' : html`<span class="exam-qitem-tools">
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-exam-pb="up" data-id="${q.id}" aria-label="Move up" ${index === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-exam-pb="down" data-id="${q.id}" aria-label="Move down" ${index === questions.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-exam-pb="delete" data-id="${q.id}" aria-label="Delete question ${index + 1}">×</button>
      </span>`}
    </li>`)}`;
}

const addMarkup = () => html`<span class="field-label">Add question</span>
  <div class="exam-add-buttons">${Object.entries(QUESTION_TYPES).map(([type, info]) => html`
    <button type="button" class="btn btn-secondary btn-sm" data-exam-pb="add" data-type="${type}">+ ${info.name}</button>`)}</div>`;

const EMPTY_EDITOR = html`<div class="empty-state exam-notice"><h2 class="exam-notice-title">Start the paper</h2>
  <p class="muted">Add a multiple choice, coding, MongoDB or SQL question from the list.</p></div>`;

/** The question list and the add/import tools (hidden on a read-only paper). */
function paintQuestionList(host, $, presenter) {
  const { readOnly } = presenter;
  $('list').innerHTML = listMarkup(presenter.questions, presenter.selected, readOnly);
  $('add').innerHTML = readOnly ? '' : addMarkup();
  host.querySelectorAll('[data-exam-pb="import"]').forEach((b) => { b.hidden = readOnly; });
}

/**
 * The editor pane: remounts the question editor only when the target
 * question (its key) changes; shows the empty state when nothing is selected.
 */
function createEditorSlot(slot, mount) {
  let editor = null;
  let key = '';
  return {
    show(target) {
      if (target.key === key) return;
      key = target.key;
      editor?.destroy();
      editor = null;
      if (!target.id) {
        slot.innerHTML = EMPTY_EDITOR;
        return;
      }
      editor = mount(target);
    },
    rerender() { editor?.rerender(); },
    destroy() { editor?.destroy(); },
  };
}

/** Clicks in the question list, the undo bar and the tools. */
function bindBuilderEvents(host, presenter, { paintSelection, showDatasets }) {
  return [
    on(host, 'click', '[data-exam-pb="select"]', (event, button) => { presenter.select(button.dataset.id); paintSelection(); }),
    on(host, 'click', '[data-exam-pb="add"][data-type]', (event, button) => presenter.add(button.dataset.type)),
    on(host, 'click', '[data-exam-pb="up"]', (event, button) => presenter.move(button.dataset.id, -1)),
    on(host, 'click', '[data-exam-pb="down"]', (event, button) => presenter.move(button.dataset.id, 1)),
    on(host, 'click', '[data-exam-pb="delete"]', (event, button) => presenter.remove(button.dataset.id)),
    on(host, 'click', '[data-exam-pb="undo-action"]', () => presenter.undo()),
    on(host, 'click', '[data-exam-pb="retry"]', () => presenter.retry()),
    on(host, 'click', '[data-exam-pb="datasets"]', showDatasets),
    on(host, 'click', '[data-exam-pb="import"]', (event, button) => withBusy(button, async () => {
      const [file] = await pickFiles({ accept: '.json,application/json' });
      if (file) await presenter.importFile(file);
    }, 'Importing…')),
    on(host, 'click', '[data-exam-pb="export"]', (event, button) => withBusy(button, () => presenter.exportFile(), 'Exporting…')),
  ];
}

/**
 * @param {HTMLElement} host
 * @param {{app: import('../../app.js').ExamApp, getExam: () => object, store: import('../../services/paper-store.js').PaperStore,
 *          setDatasets: (datasets: object[]) => void, reload: () => Promise<void>}} options
 * @returns {{destroy: () => void}}
 */
export function mountPaperBuilder(host, { app, getExam, store, setDatasets, reload }) {
  const roomId = getExam().roomId;
  const presenter = new PaperBuilder({
    store, getExam, reload, ui: browserUi,
    importPaper: (paper, options) => importPaper(app, roomId, paper, options),
    exportPaper: (exam) => exportPaper(app, exam),
  });
  render(host, frame());
  const $ = (name) => host.querySelector(`[data-exam-pb="${name}"]`);
  const editor = createEditorSlot($('editor'), (target) => mountQuestionEditor($('editor'), {
    store, id: target.id, index: target.index, app, roomId,
    datasets: () => getExam().datasets ?? [], openDatasets: showDatasets,
  }));

  const paintStatus = () => { $('status').innerHTML = statusMarkup(presenter.status()); };
  const paintList = () => paintQuestionList(host, $, presenter);
  const paintEditor = () => editor.show(presenter.editorTarget());
  const paintUndo = ({ undo }) => {
    const bar = $('undo');
    bar.hidden = !undo;
    if (undo) bar.innerHTML = html`<span>${undo}</span><button type="button" class="btn btn-ghost btn-sm" data-exam-pb="undo-action">Undo</button>`;
  };
  const showDatasets = () => openDatasets(app, {
    roomId, datasets: getExam().datasets ?? [], readOnly: store.readOnly,
    onChange: (datasets) => {
      setDatasets(datasets);
      editor.rerender();
    },
  });

  const offs = [
    store.subscribe((event) => {
      paintStatus();
      if (event.structure || event.merged || event.ids) paintList();
      if (event.structure) paintEditor();
    }),
    presenter.state.watch('undo', paintUndo),
    ...bindBuilderEvents(host, presenter, { paintSelection: () => { paintList(); paintEditor(); }, showDatasets }),
  ];
  paintStatus();
  paintList();
  paintEditor();
  return {
    destroy() {
      presenter.dispose();
      offs.forEach((off) => off());
      editor.destroy();
    },
  };
}
