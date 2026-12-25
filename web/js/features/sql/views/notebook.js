/**
 * SQL notebook view for .sql files: the file split into cells, each with its
 * own editor and output, run one by one against the file's sandbox.
 * Runs go through the workspace (Run/Stop, history): the view records what
 * to run and calls workbench.run(); the runner then calls runCells().
 */
import { debounce, html, on, raw, render } from '../../../core/dom.js';
import { createCodeEditor } from '../../../ui/code-editor.js';
import { insertCell, joinCells, removeCell, splitCells } from '../domain/notebook.js';
import { renderFailure, renderResult } from './results.js';

const ICON_RUN = '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';


/** Cell output kind -> how it is drawn (anything else is a failure). */
const OUTPUT_RENDERERS = Object.freeze({
  running: (host) => render(host, html`<p class="sql-muted">Running…</p>`),
  stopped: (host) => render(host, html`<p class="sql-muted">Stopped.</p>`),
  result: (host, output) => renderResult(host, output.result, { compact: true }),
});

const renderOutputFailure = (host, output) => renderFailure(host, { title: 'Query failed', message: output.error?.message || 'The query failed.' });

/**
 * @param {{executor: import('../services/executor.js').SqlExecutor, notebooks: import('../services/notebook-registry.js').NotebookRegistry,
 *          hint?: (cm: object, language: string) => object|null}} deps
 * @returns {import('../../../contracts/workspace.js').RunnerView}
 */
export function createNotebookView({ executor, notebooks, hint }) {
  return {
    id: 'notebook',
    label: 'Notebook',
    mount(host, { file, workbench }) {
      const notebook = new Notebook(host, { file, workbench, executor, hint, notebooks });
      notebooks.add(file.path, notebook);
      return () => {
        notebooks.delete(file.path, notebook);
        notebook.destroy();
      };
    },
  };
}

class Notebook {
  #host;
  #path;
  #workbench;
  #executor;
  #hint;
  #notebooks;
  #cells = [];
  #editors = [];
  #focused = 0;
  #request = null;
  #lastWritten = null;
  #offs = [];
  #save;

  constructor(host, { file, workbench, executor, hint, notebooks }) {
    this.#host = host;
    this.#notebooks = notebooks;
    this.#path = file.path;
    this.#workbench = workbench;
    this.#executor = executor;
    this.#hint = hint;
    this.#save = debounce(() => this.#writeBack(), 250);
    this.#offs.push(
      on(host, 'click', '[data-nb]', (_event, el) => this.#action(el.dataset.nb, Number(el.closest('[data-cell]')?.dataset.cell ?? el.dataset.index))),
      workbench.on('file:changed', ({ path, content }) => {
        if (path === this.#path && content !== this.#lastWritten && content !== joinCells(this.#values())) this.#load(content);
      }),
      executor.sandboxes.onChange(({ path }) => { if (path === null || path === this.#path) this.#drawHeader(); }),
    );
    this.#load(file.content);
  }

  destroy() {
    this.#writeBack();
    this.#offs.forEach((off) => off());
    this.#editors.forEach((editor) => editor.destroy());
    this.#editors = [];
  }

  /** What the next run should execute: a requested cell / all, else the focused cell. */
  takeRequest() {
    const request = this.#request ?? { mode: 'cell', index: this.#focused };
    this.#request = null;
    this.#writeBack();
    return request.mode === 'all' ? this.#cells.map((_, i) => i) : [Math.min(request.index, this.#cells.length - 1)];
  }

  /**
   * Run cells in order, stopping at the first failure or when aborted.
   * @returns {Promise<{ok: boolean, status: string, last: object|null, ran: number}>}
   */
  async runCells(indices, { maxResults, signal, onResult }) {
    let last = null;
    let ran = 0;
    for (const index of indices) {
      if (signal?.aborted) break;
      const query = this.#values()[index]?.trim();
      if (!query) continue;
      this.#setOutput(index, { kind: 'running' });
      try {
        const { result, persisted } = await this.#executor.execute(this.#path, query, { maxResults, signal });
        last = { index, result, persisted };
        ran += 1;
        this.#setOutput(index, { kind: 'result', result });
        onResult?.(last);
      } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) {
          this.#setOutput(index, { kind: 'stopped' });
          throw error;
        }
        this.#setOutput(index, { kind: 'error', error, query });
        return { ok: false, status: 'query_failed', last: { index, error, query }, ran };
      }
    }
    return { ok: true, status: ran ? 'ok' : 'empty', last, ran };
  }

  redrawOutputs() {
    this.#cells.forEach((_, i) => this.#drawOutput(i));
    this.#drawHeader();
  }

  // ── Internals ──────────────────────────────────────────────────────────
  #values() {
    return this.#editors.length ? this.#editors.map((editor) => editor.value) : this.#cells;
  }

  #outputs() {
    return this.#notebooks.outputsFor(this.#path);
  }

  #load(content) {
    this.#cells = splitCells(content);
    this.#lastWritten = content;
    this.#draw();
  }

  #writeBack() {
    if (!this.#editors.length) return;
    this.#cells = this.#values();
    const content = joinCells(this.#cells);
    const current = this.#workbench.readFile(this.#path)?.content;
    // Only rewrite the file when a cell really changed (opening must not reformat it).
    if (current !== undefined && joinCells(splitCells(current)) === content) return;
    this.#lastWritten = content;
    this.#workbench.writeFile(this.#path, content);
  }

  #draw() {
    this.#editors.forEach((editor) => editor.destroy());
    this.#editors = [];
    render(this.#host, html`<div class="sql-nb">
      <div class="sql-nb-head"></div>
      ${this.#cells.map((_, i) => html`
        <section class="sql-nb-cell" data-cell="${i}">
          <div class="sql-nb-cell-head">
            <span class="sql-nb-cell-title">Cell ${i + 1}</span>
            <span class="sql-nb-cell-lang">SQL</span>
            <span class="sql-nb-spacer"></span>
            <button type="button" class="sql-nb-icon sql-nb-run" data-nb="run" title="Run cell (Ctrl+Enter)" aria-label="Run cell ${i + 1}" data-rate-limited>${raw(ICON_RUN)}</button>
            <button type="button" class="sql-nb-icon" data-nb="clear" title="Clear output" aria-label="Clear output of cell ${i + 1}">⌫</button>
            <button type="button" class="sql-nb-icon sql-nb-delete" data-nb="delete" title="Delete cell" aria-label="Delete cell ${i + 1}">✕</button>
          </div>
          <div class="sql-nb-editor"></div>
          <div class="sql-nb-output" aria-live="polite"></div>
        </section>
        <div class="sql-nb-insert"><button type="button" data-nb="add" data-index="${i + 1}">+ Add cell</button></div>`)}
    </div>`);
    this.#host.querySelectorAll('.sql-nb-cell').forEach((section, i) => {
      const editor = createCodeEditor(section.querySelector('.sql-nb-editor'), {
        language: 'sql',
        value: this.#cells[i],
        hint: this.#hint,
        onChange: () => this.#save(),
        cmOptions: { viewportMargin: Infinity, lineWrapping: true },
      });
      editor.cm.on('focus', () => { this.#focused = i; this.#markFocused(); });
      this.#editors.push(editor);
      this.#drawOutput(i);
    });
    this.#focused = Math.min(this.#focused, this.#cells.length - 1);
    this.#markFocused();
    this.#drawHeader();
  }

  #drawHeader() {
    const head = this.#host.querySelector('.sql-nb-head');
    if (!head) return;
    const modified = this.#executor.sandboxes.has(this.#path);
    render(head, html`
      <strong>SQL Notebook</strong>
      <span class="sql-muted">${this.#cells.length} ${this.#cells.length === 1 ? 'cell' : 'cells'}</span>
      <span class="badge ${modified ? 'sql-badge-modified' : ''}" title="${modified ? 'This file changed its tables; queries run on its own copy' : 'Queries run on the practice tables'}">${modified ? 'own data' : 'practice data'}</span>
      <span class="sql-nb-spacer"></span>
      <button type="button" class="btn btn-secondary btn-sm" data-nb="run-all" data-rate-limited>Run all</button>
      <button type="button" class="btn btn-ghost btn-sm" data-nb="add" data-index="${this.#cells.length}">+ Cell</button>
      <button type="button" class="btn btn-ghost btn-sm" data-nb="restart" title="Forget this file's changes and outputs">Restart runtime</button>`);
  }

  #markFocused() {
    this.#host.querySelectorAll('.sql-nb-cell').forEach((cell, i) => cell.classList.toggle('is-focused', i === this.#focused));
  }

  #setOutput(index, output) {
    this.#outputs()[index] = output;
    this.#drawOutput(index);
  }

  #drawOutput(index) {
    const host = this.#host.querySelector(`.sql-nb-cell[data-cell="${index}"] .sql-nb-output`);
    if (!host) return;
    const output = this.#outputs()[index];
    host.dataset.kind = output?.kind ?? 'empty';
    if (!output) { render(host, ''); return; }
    (Object.hasOwn(OUTPUT_RENDERERS, output.kind) ? OUTPUT_RENDERERS[output.kind] : renderOutputFailure)(host, output);
  }

  /** Cell toolbar action -> handler (index: the cell). */
  #actions = {
    run: (index) => this.#requestRun({ mode: 'cell', index }),
    'run-all': () => this.#requestRun({ mode: 'all' }),
    clear: (index) => this.#setOutput(index, undefined),
    add: (index) => this.#restructure(insertCell(this.#values(), index), (outs) => outs.splice(index, 0, undefined), index),
    delete: (index) => this.#restructure(removeCell(this.#values(), index), (outs) => outs.splice(index, 1), Math.max(0, index - 1)),
    restart: () => {
      this.#executor.sandboxes.reset(this.#path);
      this.#notebooks.forgetOutputs(this.#path);
      this.redrawOutputs();
    },
  };

  #action(kind, index) {
    if (Object.hasOwn(this.#actions, kind)) this.#actions[kind](index);
  }

  #requestRun(request) {
    this.#request = request;
    if (request.mode === 'cell') this.#focused = request.index;
    this.#workbench.run();
  }

  #restructure(cells, shiftOutputs, focus) {
    shiftOutputs(this.#outputs());
    this.#cells = cells;
    const content = joinCells(cells);
    this.#lastWritten = content;
    this.#workbench.writeFile(this.#path, content);
    this.#focused = Math.min(focus, cells.length - 1);
    this.#draw();
    this.#editors[this.#focused]?.focus();
  }
}
