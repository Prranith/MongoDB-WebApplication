/**
 * The editor for one question: the common fields plus the part for its type.
 * Typing updates the paper store without re-rendering (focus stays put);
 * structural changes (options, languages, test cases) re-render the editor.
 */
import { html, render } from '../../../../core/dom.js';
import { typeInfo } from '../../model/questions.js';
import { typeChip } from '../shared/ui.js';
import { bindCommonFields, commonFields } from './editors/common.js';
import { editorFor } from './editors/index.js';

/**
 * @param {HTMLElement} host
 * @param {{store: import('../../services/paper-store.js').PaperStore, id: string, index: number, app: object,
 *          roomId: string, datasets: () => object[], openDatasets: () => void}} options
 * @returns {{destroy: () => void, rerender: () => void}}
 */
export function mountQuestionEditor(host, { store, id, index, app, roomId, datasets, openDatasets }) {
  const ui = { language: '', field: 'starterCode' };
  let cleanups = [];
  const question = () => store.find(id);
  const update = (change, options) => store.update(id, change, options);

  const teardown = () => {
    cleanups.forEach((fn) => fn());
    cleanups = [];
  };

  const paint = () => {
    teardown();
    const q = question();
    if (!q) return;
    const readOnly = store.readOnly;
    const editor = editorFor(q.type);
    const typePart = editor.fields(q, { readOnly, ui, datasets: datasets() });
    render(host, html`
      <article class="exam-q-editor" aria-label="Question ${index + 1}">
        <header class="exam-q-editor-head">
          <span class="exam-q-num">Q${index + 1}</span>${typeChip(q.type)}
          <span class="muted">${typeInfo(q.type).name}</span>
          <span class="mono muted exam-small exam-q-id" title="Question id">${q.id}</span>
        </header>
        ${commonFields(q, { readOnly, mediaEnabled: app.has('media') })}
        <div class="exam-q-type-part">${typePart}</div>
      </article>`);
    const common = { question, update, app, roomId, readOnly };
    cleanups.push(bindCommonFields(host, common));
    cleanups.push(editor.bind(host, { ...common, ui, rerender: paint, flush: () => store.flush(), openDatasets }));
  };

  const stop = store.subscribe((event) => {
    if (event.structure && (!event.ids || event.ids.includes(id))) paint();
  });
  paint();
  return {
    rerender: paint,
    destroy() {
      stop();
      teardown();
    },
  };
}
