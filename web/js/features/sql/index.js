/**
 * SQL playground inside the workspace: the .sql runner with per-file
 * sandboxes, the notebook view, the tables explorer and SQL completion.
 */
import { EXTENSION_POINTS } from '../../contracts/extensions.js';
import { defineFeature } from '../../core/features.js';
import { createSqlRunner } from './runner.js';
import { SqlExecutor } from './services/executor.js';
import { SqlSandboxes } from './services/sandboxes.js';
import { SqlTables } from './services/tables.js';
import { createExplorerSection } from './views/explorer-section.js';
import { createSqlHint } from './views/hint.js';
import { NotebookRegistry } from './services/notebook-registry.js';
import { createNotebookView } from './views/notebook.js';

export default defineFeature({
  name: 'sql',
  requires: ['sql_playground'],
  styles: [new URL('./sql.css', import.meta.url).pathname],

  setup(ctx) {
    const registry = ctx.extensions.get(EXTENSION_POINTS.WORKSPACE_RUNNERS);
    if (!registry) {
      console.warn('[sql] the workspace feature is not available; nothing to contribute to');
      return;
    }
    const api = ctx.api.sql;
    const sandboxes = new SqlSandboxes();
    const executor = new SqlExecutor({ api, sandboxes });
    const tables = new SqlTables({ api, sandboxes });
    const notebooks = new NotebookRegistry();
    let workbench = null;
    const activePath = () => workbench?.activeFile()?.path ?? null;
    const hint = createSqlHint({ tables, activePath });
    const reset = (path) => {
      sandboxes.reset(path);
      notebooks.clearOutputs(path);
    };

    registry.register(createSqlRunner({
      executor,
      notebooks,
      hint,
      notebookView: createNotebookView({ executor, notebooks, hint }),
      attach: (wb) => {
        workbench = wb;
        sandboxes.attach(wb);
        wb.on('file:deleted', ({ path }) => notebooks.clearOutputs(path));
      },
    }));
    registry.addSection('databases', createExplorerSection({ tables, sandboxes, onReset: reset }));
  },
});
