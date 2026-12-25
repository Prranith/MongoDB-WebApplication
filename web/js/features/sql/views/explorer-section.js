/**
 * "SQL tables" section of the Databases panel: the tables the active .sql
 * file sees (its own copy once it changed data, else the practice tables),
 * with columns, row counts, a quick query, a row preview and a reset.
 * The view reads tables through the SqlTables service (no API calls here).
 */
import { html, on, render } from '../../../core/dom.js';
import { confirmDialog } from '../../../ui/dialog.js';
import { toast, toastError } from '../../../ui/toast.js';
import { bareIdent } from '../domain/results.js';

const SQL_FILE = /\.sql$/i;
const PREVIEW_ROWS = 20;

/**
 * @param {{tables: import('../services/tables.js').SqlTables,
 *          sandboxes: import('../services/sandboxes.js').SqlSandboxes, onReset: (path: string) => void}} deps
 * @returns {import('../../../contracts/workspace.js').Section}
 */
export function createExplorerSection(deps) {
  return {
    id: 'sql-explorer',
    title: 'SQL · tables',
    order: 20,
    mount(host, workbench) {
      const view = new TablesExplorer(host, { ...deps, workbench });
      return () => view.destroy();
    },
  };
}

class TablesExplorer {
  #host;
  #deps;
  #open = new Set();
  #state = 'loading';
  #offs = [];

  constructor(host, deps) {
    this.#host = host;
    this.#deps = deps;
    this.#offs.push(
      on(host, 'click', '[data-sqlx]', (_e, el) => this.#action(el.dataset.sqlx, el.closest('[data-table]')?.dataset.table)),
      deps.workbench.on('active', () => this.#draw()),
      deps.sandboxes.onChange(() => this.#draw()),
    );
    this.#load();
  }

  destroy() {
    this.#offs.forEach((off) => off());
  }

  #activeSqlPath() {
    const file = this.#deps.workbench.activeFile();
    return file && !file.readOnly && SQL_FILE.test(file.path) ? file.path : null;
  }

  async #load(refresh = false) {
    this.#state = 'loading';
    this.#draw();
    try {
      await this.#deps.tables.practice({ refresh });
      this.#state = 'ready';
    } catch {
      this.#state = 'failed';
    }
    this.#draw();
  }

  #draw() {
    const path = this.#activeSqlPath();
    const own = path ? this.#deps.sandboxes.has(path) : false;
    const list = this.#deps.tables.forFile(path);
    const status = own
      ? html`<div class="sql-x-status is-own"><span>Tables of <strong>${path.split('/').pop()}</strong> (changed by its queries)</span>
          <button type="button" class="btn btn-ghost btn-sm" data-sqlx="reset">Reset to practice data</button></div>`
      : html`<div class="sql-x-status"><span>${path ? 'Practice tables (this file has not changed any data)' : 'Practice tables'}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-sqlx="refresh" title="Reload" aria-label="Reload tables">↻</button></div>`;
    const notice = !own && this.#state === 'loading' ? html`<p class="sql-muted">Loading tables…</p>`
      : !own && this.#state === 'failed' ? html`<p class="sql-muted">Tables are unavailable right now. <button type="button" class="btn btn-ghost btn-sm" data-sqlx="refresh">Retry</button></p>`
        : '';
    render(this.#host, html`<div class="sql-x">${status}${notice}
      <ul class="sql-x-tables">${list.map((table) => this.#row(table))}</ul>
      <p class="sql-x-note">Each .sql file runs on its own copy of the data. Changes (INSERT, UPDATE, CREATE…) are kept in this browser for that file only.</p>
    </div>`);
  }

  #row(table) {
    const open = this.#open.has(table.name);
    return html`<li class="sql-x-table${open ? ' is-open' : ''}" data-table="${table.name}">
      <button type="button" class="sql-x-head" data-sqlx="toggle" aria-expanded="${String(open)}">
        <span class="sql-x-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>
        <span class="sql-x-name">${table.name}</span>
        <span class="sql-x-count">${Number(table.rowCount ?? 0).toLocaleString()}</span>
      </button>
      ${open ? html`<div class="sql-x-body">
        <div class="sql-x-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-sqlx="query">Query</button>
          <button type="button" class="btn btn-ghost btn-sm" data-sqlx="preview">Preview rows</button>
        </div>
        <table class="sql-x-columns"><tbody>${table.columns.map((c) => html`
          <tr><td class="sql-x-col">${c.name}${c.pk ? html` <span class="sql-x-pk" title="Primary key">PK</span>` : ''}</td><td class="sql-x-type">${c.type || 'ANY'}${c.notnull ? ' NOT NULL' : ''}</td></tr>`)}</tbody></table>
      </div>` : ''}
    </li>`;
  }

  async #action(kind, name) {
    try {
      if (kind === 'refresh') await this.#load(true);
      else if (kind === 'reset') await this.#reset();
      else if (name && kind === 'toggle') {
        if (this.#open.has(name)) this.#open.delete(name); else this.#open.add(name);
        this.#draw();
      } else if (name && kind === 'query') this.#query(name);
      else if (name && kind === 'preview') await this.#preview(name);
    } catch (error) {
      toastError(error);
    }
  }

  async #reset() {
    const path = this.#activeSqlPath();
    if (!path) return;
    const ok = await confirmDialog('Reset tables?', `Forget every change ${path.split('/').pop()} made to the data and start again from the practice tables?`, { confirmLabel: 'Reset', danger: true });
    if (!ok) return;
    this.#deps.onReset(path);
    toast('Tables reset to the practice data', { kind: 'success', timeout: 2000 });
  }

  #query(name) {
    const { workbench } = this.#deps;
    const text = `SELECT * FROM ${bareIdent(name)} LIMIT 20;`;
    if (this.#activeSqlPath()) workbench.insertText(text);
    else workbench.createFile(`${name.replace(/[^\w.-]/g, '_')}.sql`, `${text}\n`);
  }

  async #preview(name) {
    const { tables, workbench } = this.#deps;
    const path = this.#activeSqlPath();
    const rows = await tables.preview(path, name, PREVIEW_ROWS);
    workbench.openPreview({ id: `sql:${path ?? ''}:${name}`, title: `${name} (preview).json`, content: JSON.stringify(rows, null, 2), language: 'json' });
  }
}
