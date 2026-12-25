/**
 * "MongoDB" section of the Databases panel: practice and custom collections
 * with counts; per collection its schema, documented joins, sample documents
 * and a quick query; uploading and deleting the user's own collections.
 * The view depends on the MongoCatalog service only (no API calls here).
 */
import { html, on, render } from '../../../core/dom.js';
import { confirmDialog, promptDialog } from '../../../ui/dialog.js';
import { toast, toastError } from '../../../ui/toast.js';
import { DatasetError, collectionRef, parseDataset, suggestName, validateCollectionName } from '../domain/custom-collections.js';
import { RELATIONS } from '../domain/schema.js';
import { insertQuery } from '../services/query-insert.js';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const SAMPLE_LIMIT = 20;

/**
 * @param {{catalog: import('../services/catalog.js').MongoCatalog}} deps
 * @returns {import('../../../contracts/workspace.js').Section}
 */
export function createExplorerSection({ catalog }) {
  return {
    id: 'mongo-explorer',
    title: 'MongoDB · practice_db',
    order: 10,
    mount(host, workbench) {
      const view = new Explorer(host, { catalog, workbench });
      return () => view.destroy();
    },
  };
}

class Explorer {
  #host;
  #deps;
  #filter = '';
  #open = null;
  #details = new Map();
  #state = 'loading';
  #offs = [];

  constructor(host, deps) {
    this.#host = host;
    this.#deps = deps;
    render(host, html`<div class="mongo-explorer">
      <div class="mongo-explorer-tools">
        <input class="input mongo-explorer-filter" type="search" placeholder="Filter collections" aria-label="Filter collections"/>
        <button type="button" class="btn btn-secondary btn-sm" data-explorer="upload" title="Upload a JSON dataset as your own collection">Upload JSON</button>
        <button type="button" class="btn btn-ghost btn-sm" data-explorer="refresh" title="Reload collections" aria-label="Reload collections">↻</button>
      </div>
      <div class="mongo-explorer-list" aria-live="polite"></div>
    </div>`);
    const input = host.querySelector('.mongo-explorer-filter');
    const onInput = () => { this.#filter = input.value.trim().toLowerCase(); this.#draw(); };
    input.addEventListener('input', onInput);
    this.#offs.push(
      () => input.removeEventListener('input', onInput),
      deps.catalog.onChange(() => { this.#details.clear(); this.#draw(); }),
      on(host, 'click', '[data-explorer]', (_e, el) => this.#action(el.dataset.explorer, el.closest('[data-collection]')?.dataset.collection)),
    );
    this.#load();
  }

  destroy() {
    this.#offs.forEach((off) => off());
  }

  async #load(refresh = false) {
    this.#state = 'loading';
    this.#draw();
    try {
      await this.#deps.catalog.practice({ refresh });
      this.#state = 'ready';
    } catch (error) {
      this.#state = error?.isNetwork || error?.status >= 500 ? 'offline' : 'failed';
    }
    this.#draw();
  }

  #draw() {
    const list = this.#host.querySelector('.mongo-explorer-list');
    const all = this.#deps.catalog.collections();
    const rows = all.filter((c) => !this.#filter || c.name.toLowerCase().includes(this.#filter));
    const notice = this.#state === 'loading' ? html`<p class="mongo-muted">Loading collections…</p>`
      : this.#state !== 'ready' ? html`<p class="mongo-muted">Practice collections are unavailable right now. <button type="button" class="btn btn-ghost btn-sm" data-explorer="refresh">Retry</button></p>`
        : '';
    render(list, html`${notice}
      ${rows.length ? html`<ul class="mongo-collections">${rows.map((c) => this.#row(c))}</ul>`
        : this.#state === 'ready' ? html`<p class="mongo-muted">${this.#filter ? 'No collections match.' : 'No collections yet.'}</p>` : ''}
      <p class="mongo-explorer-note">Your uploads stay in this browser and are sent with the queries that use them. A collection with the same name as practice data replaces it in your queries.</p>`);
  }

  #row(c) {
    const open = this.#open === c.name;
    return html`<li class="mongo-collection${open ? ' is-open' : ''}" data-collection="${c.name}">
      <button type="button" class="mongo-collection-head" data-explorer="toggle" aria-expanded="${String(open)}">
        <span class="mongo-collection-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>
        <span class="mongo-collection-name">${c.name}</span>
        ${c.custom ? html`<span class="badge mongo-badge-custom" title="${c.shadows ? 'Your upload; replaces the practice collection in your queries' : 'Your upload'}">${c.shadows ? 'yours · shadows' : 'yours'}</span>` : ''}
        <span class="mongo-collection-count">${Number(c.count ?? 0).toLocaleString()}</span>
      </button>
      ${open ? this.#detailsMarkup(c) : ''}
    </li>`;
  }

  #detailsMarkup(c) {
    const info = this.#details.get(c.name);
    const relations = c.custom ? [] : RELATIONS[c.name] ?? [];
    let schema;
    if (!info || info.state === 'loading') schema = html`<p class="mongo-muted">Loading schema…</p>`;
    else if (info.state === 'failed') schema = html`<p class="mongo-muted">Schema unavailable.</p>`;
    else {
      const fields = Object.entries(info.fields);
      schema = fields.length ? html`<table class="mongo-schema"><tbody>${fields.map(([path, types]) => html`
        <tr><td class="mongo-schema-path" style="--mongo-depth:${path.split('.').length - 1}">${path.split('.').pop()}</td><td class="mongo-schema-types">${types.join(' | ')}</td></tr>`)}</tbody></table>`
        : html`<p class="mongo-muted">No fields.</p>`;
    }
    return html`<div class="mongo-collection-body">
      <div class="mongo-collection-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-explorer="query">Query</button>
        <button type="button" class="btn btn-ghost btn-sm" data-explorer="sample">Sample documents</button>
        ${c.custom ? html`<button type="button" class="btn btn-ghost btn-sm mongo-danger" data-explorer="delete">Delete</button>` : ''}
      </div>
      <p class="mongo-collection-label">Fields</p>
      ${schema}
      ${relations.length ? html`<p class="mongo-collection-label">Joins</p>
        <ul class="mongo-relations">${relations.map((r) => html`<li><code>${r.field}</code> → <code>${r.to}</code> <span class="badge">${r.cardinality}</span><small>${r.note}</small></li>`)}</ul>` : ''}
    </div>`;
  }

  async #action(kind, name) {
    try {
      if (kind === 'refresh') return this.#load(true);
      if (kind === 'upload') return this.#upload();
      if (!name) return undefined;
      if (kind === 'toggle') return this.#toggle(name);
      if (kind === 'query') return this.#query(name);
      if (kind === 'sample') return this.#sample(name);
      if (kind === 'delete') return this.#delete(name);
    } catch (error) {
      toastError(error);
    }
    return undefined;
  }

  #toggle(name) {
    this.#open = this.#open === name ? null : name;
    this.#draw();
    if (this.#open && !this.#details.has(name)) this.#loadSchema(name);
  }

  async #loadSchema(name) {
    const { catalog } = this.#deps;
    const own = catalog.customSchema(name);
    if (own) {
      this.#details.set(name, { state: 'ready', fields: own });
      this.#draw();
      return;
    }
    this.#details.set(name, { state: 'loading' });
    try {
      this.#details.set(name, { state: 'ready', fields: await catalog.schema(name) });
    } catch {
      this.#details.set(name, { state: 'failed' });
    }
    if (this.#open === name) this.#draw();
  }

  #query(name) {
    insertQuery(this.#deps.workbench, `${collectionRef(name)}.find({})`, `${name.replace(/[^\w.-]/g, '_')}.mongodb`);
  }

  async #sample(name) {
    const { catalog, workbench } = this.#deps;
    const documents = await catalog.sample(name, SAMPLE_LIMIT);
    workbench.openPreview({
      id: `mongo:${name}`,
      title: `${name} (sample).json`,
      content: JSON.stringify(documents, null, 2),
      language: 'json',
    });
  }

  async #delete(name) {
    const ok = await confirmDialog('Delete collection?', `“${name}” will be removed from this browser. Queries will use the practice data again if a collection with this name exists there.`, { confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    this.#deps.catalog.remove(name);
    if (this.#open === name) this.#open = null;
    toast(`Deleted ${name}`, { kind: 'success', timeout: 1800 });
  }

  async #upload() {
    const file = await pickFile('.json,.ndjson,.jsonl,application/json');
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      toast(`That file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`, { kind: 'error' });
      return;
    }
    let documents;
    try {
      documents = parseDataset(await file.text());
    } catch (error) {
      toast(error instanceof DatasetError ? error.message : 'The file could not be read.', { kind: 'error', timeout: 6000 });
      return;
    }
    const { catalog } = this.#deps;
    const existing = Object.keys(catalog.custom);
    let name = suggestName(file.name);
    for (;;) {
      name = (await promptDialog(`Name the collection (${documents.length.toLocaleString()} documents)`, { value: name, placeholder: 'collection_name', confirmLabel: 'Save' }))?.trim();
      if (!name) return;
      const problem = validateCollectionName(name, { existing });
      if (!problem) break;
      toast(problem, { kind: 'error', timeout: 6000 });
    }
    if (catalog.isCustom(name) && !(await confirmDialog('Replace collection?', `You already have “${name}”. Replace it with this file?`, { confirmLabel: 'Replace', danger: true }))) return;
    if (!catalog.isCustom(name) && catalog.practiceLoaded.some((c) => c.name === name)
      && !(await confirmDialog('Shadow practice data?', `“${name}” is a practice collection. Your upload will replace it in your queries until you delete it.`, { confirmLabel: 'Use mine' }))) return;
    try {
      catalog.save(name, documents);
    } catch (error) {
      toast(error.message, { kind: 'error', timeout: 6000 });
      return;
    }
    this.#open = name;
    this.#details.delete(name);
    this.#draw();
    this.#loadSchema(name);
    toast(`Saved ${name} (${documents.length.toLocaleString()} documents)`, { kind: 'success' });
  }
}

/** Ask the browser for one file. Resolves null when the picker is dismissed. */
function pickFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}
