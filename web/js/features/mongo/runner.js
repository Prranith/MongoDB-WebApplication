/**
 * Workspace runner for .mongodb files: sends the query (or the selection)
 * with the user's referenced collections and renders the result.
 */
import { errorLocation, cleanMessage, describeFailure } from './domain/query-error.js';
import { createMongoHint } from './views/hint.js';
import { renderFailure, renderResult } from './views/results.js';

const MAX_LIMIT = 1000;
const FAILURE_TITLES = {
  cancelled: 'Stopped', unavailable: 'Playground unavailable', rate_limited: 'Slow down',
  timeout: 'Query timed out', invalid: 'Request rejected', error: 'Query failed',
};

/**
 * @param {{api: import('../../api/mongo.js').MongoApi,
 *          catalog: import('./services/catalog.js').MongoCatalog,
 *          snippets: import('./services/snippets.js').SnippetLibrary}} deps
 * @returns {import('../../contracts/workspace.js').Runner}
 */
export function createMongoRunner({ api, catalog, snippets }) {
  return {
    id: 'mongo',
    label: 'MongoDB',
    extensions: ['mongodb', 'mongo'],
    language: 'mongodb',
    hint: createMongoHint({ catalog, snippets }),
    describe: () => ({ label: 'MongoDB · practice_db', state: 'ready' }),
    attach: (workbench) => catalog.attach(workbench),

    async run(file, ctx) {
      const useSelection = Boolean(ctx.selection?.trim());
      const source = useSelection ? ctx.selection : file.content;
      const lineOffset = useSelection ? ctx.selectionLine ?? 0 : 0;
      const box = document.createElement('div');
      ctx.console.output.append(box);
      if (!source.trim()) {
        ctx.console.setStatus('Nothing to run. Write a query such as db.orders.find({})', 'warning');
        return { ok: false, status: 'empty' };
      }

      const limit = Math.min(MAX_LIMIT, Math.max(1, Number(ctx.settings?.maxResults) || 100));
      const collections = catalog.forQuery(source);
      const names = Object.keys(collections);
      ctx.console.setStatus(useSelection ? 'Running selection…' : 'Running query…', 'running');
      if (names.length) ctx.console.log(`Using your collections: ${names.join(', ')}`, 'info');

      try {
        const result = await api.query({ query: source, limit, collections }, { signal: ctx.signal });
        renderResult(box, result);
        ctx.console.setStatus(result.truncated ? `Done · first ${limit.toLocaleString()} shown` : 'Done', 'ok');
        ctx.console.setMeta({ durationMs: result.durationMs, count: result.count });
        if (result.translated) ctx.console.log(`Ran: ${result.translated}`, 'info');
        ctx.console.show('output');
        return { ok: true, status: 'ok', durationMs: result.durationMs, count: result.count };
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        return reportFailure(error, { box, ctx, source, lineOffset });
      }
    },
  };
}

function reportFailure(error, { box, ctx, source, lineOffset }) {
  if (error?.code === 'QUERY_FAILED' && error.details?.reason !== 'timeout') {
    const at = errorLocation(error.details);
    const message = cleanMessage(error.message);
    const editorLine = at ? at.line + lineOffset : null;
    if (editorLine) ctx.markLines([{ line: editorLine, message, kind: 'error' }]);
    renderFailure(box, { title: 'Query failed', message, source, at, editorLine });
    ctx.console.setStatus(editorLine ? `Query failed at line ${editorLine}` : 'Query failed', 'error');
    ctx.console.log(`Error: ${error.message}`, 'error');
    ctx.console.show('output');
    return { ok: false, status: 'query_failed' };
  }
  const failure = describeFailure(error);
  renderFailure(box, { title: FAILURE_TITLES[failure.status] ?? 'Query failed', message: failure.message });
  ctx.console.setStatus(failure.message, failure.status === 'rate_limited' ? 'warning' : 'error');
  ctx.console.log(`Error: ${failure.message}`, 'error');
  ctx.console.show('output');
  return { ok: false, status: failure.status };
}
