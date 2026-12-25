/**
 * Workspace runner for .sql files. In the editor view it runs the file (or
 * the selection); in the notebook view it runs the requested / focused cell
 * or all cells. Each file has its own sandbox snapshot.
 */
import { describeSqlFailure } from './domain/failure.js';
import { resultCount, summarize } from './domain/results.js';
import { renderFailure, renderResult } from './views/results.js';

/**
 * @param {{executor: import('./services/executor.js').SqlExecutor,
 *          notebooks: import('./services/notebook-registry.js').NotebookRegistry,
 *          notebookView: import('../../contracts/workspace.js').RunnerView,
 *          hint: (cm: object, language: string) => object|null,
 *          attach: (workbench: object) => void}} deps
 * @returns {import('../../contracts/workspace.js').Runner}
 */
export function createSqlRunner({ executor, notebooks, notebookView, hint, attach }) {
  return {
    id: 'sql',
    label: 'SQL',
    extensions: ['sql'],
    language: 'sql',
    hint,
    views: [notebookView],
    defaultView: 'notebook',
    attach,
    describe: (file) => ({
      label: executor.sandboxes.has(file.path) ? 'SQL · own data' : 'SQL · practice tables',
      detail: 'SQL: press Ctrl+Enter to run. Each file keeps its own copy of the tables.',
      state: 'ready',
    }),

    async run(file, ctx) {
      const box = document.createElement('div');
      ctx.console.output.append(box);
      const notebook = ctx.view === 'notebook' ? notebooks.get(file.path) : null;
      if (notebook) return runNotebook(notebook, { ctx, box });
      return runScript(file, { ctx, box, executor });
    },
  };
}

async function runScript(file, { ctx, box, executor }) {
  const useSelection = Boolean(ctx.selection?.trim());
  const query = (useSelection ? ctx.selection : file.content);
  const lineOffset = useSelection ? ctx.selectionLine ?? 0 : 0;
  if (!query.trim()) {
    ctx.console.setStatus('Nothing to run. Write a query such as SELECT * FROM users;', 'warning');
    return { ok: false, status: 'empty' };
  }
  ctx.console.setStatus(useSelection ? 'Running selection…' : 'Running SQL…', 'running');
  try {
    const { result, persisted } = await executor.execute(file.path, query, { maxResults: ctx.settings?.maxResults, signal: ctx.signal });
    renderResult(box, result);
    report(ctx, result, persisted);
    return { ok: true, status: 'ok', durationMs: result.durationMs, count: resultCount(result) };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return fail(ctx, box, describeSqlFailure(error, query, lineOffset));
  }
}

async function runNotebook(notebook, { ctx, box }) {
  const indices = notebook.takeRequest();
  ctx.console.setStatus(indices.length > 1 ? `Running ${indices.length} cells…` : `Running cell ${indices[0] + 1}…`, 'running');
  const outcome = await notebook.runCells(indices, {
    maxResults: ctx.settings?.maxResults,
    signal: ctx.signal,
    onResult: ({ index, result }) => ctx.console.log(`Cell ${index + 1}: ${summarize(result)}`, 'ok'),
  });
  if (!outcome.ok) {
    const { index, error, query } = outcome.last;
    const failure = describeSqlFailure(error, query);
    ctx.console.log(`Cell ${index + 1}: ${failure.message}`, 'error');
    return fail(ctx, box, { ...failure, title: `Cell ${index + 1} failed`, line: null });
  }
  if (!outcome.last) {
    ctx.console.setStatus('Nothing to run: the cell is empty.', 'warning');
    return { ok: false, status: 'empty' };
  }
  const { index, result, persisted } = outcome.last;
  renderResult(box, result);
  report(ctx, result, persisted, indices.length > 1 ? `${outcome.ran} cells` : `Cell ${index + 1}`);
  return { ok: true, status: 'ok', durationMs: result.durationMs, count: resultCount(result) };
}

function report(ctx, result, persisted, prefix = '') {
  ctx.console.setStatus(`${prefix ? `${prefix} · ` : ''}${summarize(result)}`, 'ok');
  ctx.console.setMeta({ durationMs: result.durationMs, count: resultCount(result) });
  if (!persisted) ctx.console.log('Browser storage is full: this file\'s table changes are kept only until you reload.', 'warning');
}

function fail(ctx, box, failure) {
  renderFailure(box, failure);
  if (failure.line) ctx.markLines([{ line: failure.line, message: failure.message, kind: 'error' }]);
  ctx.console.setStatus(failure.statement ? `Statement ${failure.statement}: ${failure.message}` : failure.message, failure.status === 'rate_limited' ? 'warning' : 'error');
  ctx.console.show('output');
  return { ok: false, status: failure.status };
}
