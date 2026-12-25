/**
 * "MongoDB snippets" section of the Guide panel: searchable snippets by
 * category; clicking one inserts it into the active query file. The view
 * reads the SnippetLibrary service and inserts through services/query-insert.js.
 */
import { html, on, render } from '../../../core/dom.js';
import { toastError } from '../../../ui/toast.js';
import { insertQuery } from '../services/query-insert.js';
import { groupSnippets } from '../services/snippets.js';

/**
 * @param {{snippets: import('../services/snippets.js').SnippetLibrary}} deps
 * @returns {import('../../../contracts/workspace.js').Section}
 */
export function createSnippetsSection({ snippets }) {
  return {
    id: 'mongo-snippets',
    title: 'MongoDB snippets',
    order: 20,
    mount(host, workbench) {
      const view = new SnippetsView(host, { snippets, workbench });
      return () => view.destroy();
    },
  };
}

class SnippetsView {
  #list;
  #deps;
  #filter = '';
  #state = 'loading';
  #offs = [];

  constructor(host, deps) {
    this.#deps = deps;
    render(host, html`<div class="mongo-snippets">
        <input class="input mongo-snippets-search" type="search" placeholder="Search snippets" aria-label="Search snippets"/>
        <div class="mongo-snippets-list" aria-live="polite"></div>
      </div>`);
    this.#list = host.querySelector('.mongo-snippets-list');
    const input = host.querySelector('.mongo-snippets-search');
    const onInput = () => { this.#filter = input.value; this.#draw(); };
    input.addEventListener('input', onInput);
    this.#offs.push(
      () => input.removeEventListener('input', onInput),
      on(this.#list, 'click', '[data-snippet]', (_event, button) => {
        const item = deps.snippets.loaded[Number(button.dataset.snippet)];
        if (item) this.#insert(item);
      }),
      on(this.#list, 'click', '[data-snippets="retry"]', () => this.#load()),
    );
    this.#load();
  }

  destroy() {
    this.#offs.forEach((off) => off());
  }

  #load() {
    this.#state = 'loading';
    this.#draw();
    this.#deps.snippets.load().then(() => { this.#state = 'ready'; this.#draw(); }).catch(() => { this.#state = 'failed'; this.#draw(); });
  }

  #draw() {
    render(this.#list, this.#markup());
  }

  #markup() {
    if (this.#state === 'loading') return html`<p class="mongo-muted">Loading snippets…</p>`;
    if (this.#state === 'failed') return html`<p class="mongo-muted">Snippets could not be loaded. <button type="button" class="btn btn-ghost btn-sm" data-snippets="retry">Retry</button></p>`;
    const { loaded } = this.#deps.snippets;
    const groups = groupSnippets(loaded, this.#filter);
    if (!groups.length) return html`<p class="mongo-muted">No snippets match “${this.#filter}”.</p>`;
    return html`${groups.map((group) => html`
          <details class="mongo-snippets-group" open>
            <summary>${group.category} <span class="mongo-muted">${group.items.length}</span></summary>
            ${group.items.map((item) => html`
              <button type="button" class="mongo-snippet" data-snippet="${loaded.indexOf(item)}" title="${item.body}">
                <span class="mongo-snippet-name">${item.name}</span>
                <code class="mongo-snippet-prefix">${item.prefix}</code>
                <span class="mongo-snippet-desc">${item.description}</span>
              </button>`)}
          </details>`)}`;
  }

  #insert(item) {
    try {
      insertQuery(this.#deps.workbench, item.body, 'query.mongodb');
    } catch (error) {
      toastError(error, 'Could not insert the snippet');
    }
  }
}
