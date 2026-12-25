/**
 * Result renderers (Strategy + Registry): each way of showing query
 * documents (tree, table, JSON, nothing matched) is one strategy
 * `{id, label, draw(body, documents) => afterDraw?}`. views/results.js picks
 * one from the registry by the selected mode instead of branching; a new
 * view is one more `register` call.
 */
import { html, raw, render } from '../../../core/dom.js';
import { childrenOf, displayValue, highlightJson, toTable, typeOf } from '../domain/json-tree.js';

/**
 * @typedef {object} ResultRenderer
 * @property {string} id
 * @property {string} label           mode button text ('' for internal renderers)
 * @property {boolean} [expandable]   offers "Expand all"
 * @property {(body: HTMLElement, documents: any[], tree: LazyTree) => void} draw
 */

/**
 * The lazily expanded document tree: nodes remember their value and fill
 * their children the first time they open.
 */
export class LazyTree {
  #values = new Map();
  #nextId = 0;

  reset() { this.#values.clear(); }

  /** Markup of one key/value; objects and arrays become closed <details>. */
  node(key, value, open = false) {
    if (!childrenOf(value).length) return leaf(key, value);
    return html`<details class="mongo-tree-node" data-node="${this.#remember(value)}" ${open ? raw('open') : ''}>
      <summary>${keyMarkup(key)}<span class="mongo-val mongo-val-${typeOf(value)}">${displayValue(value)}</span></summary>
      <div class="mongo-tree-children" data-pending="true"></div>
    </details>`;
  }

  /** Render the children of an opened node once. */
  fill(details) {
    const box = details.querySelector(':scope > .mongo-tree-children');
    if (!box || box.dataset.pending !== 'true') return;
    box.dataset.pending = 'false';
    render(box, html`${childrenOf(this.#values.get(details.dataset.node)).map(([key, value]) => this.node(key, value))}`);
  }

  #remember(value) {
    const id = String(this.#nextId++);
    this.#values.set(id, value);
    return id;
  }
}

const keyMarkup = (key) => (key !== null ? html`<span class="mongo-tree-key">${key}</span><span class="mongo-tree-colon">:</span> ` : '');

const leaf = (key, value) => html`<div class="mongo-tree-leaf">${keyMarkup(key)}<span class="mongo-val mongo-val-${typeOf(value)}">${displayValue(value)}</span></div>`;

/** @type {ResultRenderer} */
export const treeRenderer = {
  id: 'tree',
  label: 'Tree',
  expandable: true,
  draw(body, documents, tree) {
    render(body, html`<div class="mongo-tree">${documents.map((doc, i) => tree.node(`${i + 1}`, doc, i === 0))}</div>`);
    body.querySelectorAll('details[open]').forEach((details) => tree.fill(details));
  },
};

/** @type {ResultRenderer} */
export const tableRenderer = {
  id: 'table',
  label: 'Table',
  draw(body, documents) {
    const { columns, rows } = toTable(documents);
    render(body, html`<div class="mongo-table-wrap"><table class="mongo-table">
        <thead><tr><th class="mongo-table-index">#</th>${columns.map((c) => html`<th>${c}</th>`)}</tr></thead>
        <tbody>${rows.map((row, i) => html`<tr><td class="mongo-table-index">${i + 1}</td>${row.map((cell) => html`<td title="${cell}">${cell}</td>`)}</tr>`)}</tbody>
      </table></div>`);
  },
};

/** @type {ResultRenderer} */
export const jsonRenderer = {
  id: 'json',
  label: 'JSON',
  draw(body, documents) {
    render(body, html`<pre class="mongo-json">${raw(highlightJson(JSON.stringify(documents, null, 2)))}</pre>`);
  },
};

/** Used whatever the mode when no document matched. @type {ResultRenderer} */
export const emptyRenderer = {
  id: 'empty',
  label: '',
  draw(body) {
    render(body, html`<p class="mongo-result-empty">No documents matched.</p>`);
  },
};

export class ResultRendererRegistry {
  /** @type {Map<string, ResultRenderer>} */
  #renderers = new Map();
  #empty;

  /** @param {{renderers: ResultRenderer[], empty: ResultRenderer}} options */
  constructor({ renderers, empty }) {
    renderers.forEach((renderer) => this.register(renderer));
    this.#empty = empty;
  }

  register(renderer) {
    if (this.#renderers.has(renderer.id)) throw new Error(`Result renderer "${renderer.id}" is already registered`);
    this.#renderers.set(renderer.id, renderer);
  }

  /** The user-selectable modes as [id, label] pairs, in registration order. */
  modes() { return [...this.#renderers.values()].map((r) => [r.id, r.label]); }

  has(id) { return this.#renderers.has(id); }

  /** The strategy for `mode` and these documents (the empty renderer when there are none). */
  pick(mode, documents) {
    if (!documents.length) return this.#empty;
    return this.#renderers.get(mode) ?? this.#renderers.values().next().value;
  }
}

/** The renderers the console offers. */
export const createResultRenderers = () => new ResultRendererRegistry({ renderers: [treeRenderer, tableRenderer, jsonRenderer], empty: emptyRenderer });
