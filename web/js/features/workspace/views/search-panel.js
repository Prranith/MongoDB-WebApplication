/** Search panel: file names and contents, match case, regular expressions. */
import { debounce, html, on, render } from '../../../core/dom.js';
import { searchFiles } from '../domain/search.js';

export class SearchPanel {
  #host;
  #controller;
  #reveal;
  #results = [];
  #off;

  /**
   * @param {HTMLElement} host
   * @param {{controller: import('../app/controller.js').WorkspaceController, reveal: (path: string, line: number, column: number) => void}} deps
   */
  constructor(host, { controller, reveal }) {
    this.#host = host;
    this.#controller = controller;
    this.#reveal = reveal;
    render(host, html`
      <div class="ws-search">
        <input class="input ws-search-input" type="search" placeholder="Search workspace" aria-label="Search workspace" autocomplete="off" spellcheck="false"/>
        <div class="ws-search-options">
          <select class="select ws-search-scope" aria-label="Search in">
            <option value="all">Names and contents</option>
            <option value="names">File names</option>
            <option value="content">File contents</option>
          </select>
          <label class="checkbox"><input type="checkbox" data-option="matchCase"/> Match case</label>
          <label class="checkbox"><input type="checkbox" data-option="regex"/> Regex</label>
        </div>
        <p class="ws-search-status" role="status">Search across the files in this browser workspace.</p>
        <div class="ws-search-results" role="list"></div>
      </div>`);
    const run = debounce(() => this.refresh(), 150);
    this.#off = [
      on(host, 'input', '.ws-search-input', run),
      on(host, 'change', 'select, input[type=checkbox]', () => this.refresh()),
      on(host, 'keydown', '.ws-search-input', (event, input) => {
        if (event.key === 'Escape' && input.value) { event.stopPropagation(); input.value = ''; this.refresh(); }
        if (event.key === 'Enter') this.refresh();
      }),
      on(host, 'click', '[data-result]', (_, button) => {
        const result = this.#results[Number(button.dataset.result)];
        if (result && result.kind !== 'folder') this.#reveal(result.path, result.line, result.column);
      }),
    ];
  }

  focus() {
    this.#host.querySelector('.ws-search-input')?.focus();
  }

  /** Re-run the current query (also called when files change). */
  refresh() {
    const query = this.#host.querySelector('.ws-search-input').value;
    const status = this.#host.querySelector('.ws-search-status');
    const list = this.#host.querySelector('.ws-search-results');
    const options = {
      scope: this.#host.querySelector('.ws-search-scope').value,
      matchCase: this.#host.querySelector('[data-option=matchCase]').checked,
      regex: this.#host.querySelector('[data-option=regex]').checked,
    };
    const entries = this.#controller.tree.visibleRows({ all: true }).map((row) => this.#controller.tree.get(row.path));
    const { results, fileCount, truncated, error } = searchFiles(entries, query, options);
    this.#results = results;
    if (!query.trim()) {
      status.textContent = 'Search across the files in this browser workspace.';
      render(list, '');
      return;
    }
    if (error) {
      status.textContent = `Invalid regular expression: ${error}`;
      render(list, '');
      return;
    }
    status.textContent = results.length
      ? `${results.length}${truncated ? '+' : ''} result${results.length === 1 ? '' : 's'} in ${fileCount} file${fileCount === 1 ? '' : 's'}`
      : 'No matches found.';
    render(list, html`${results.map((result, index) => html`
      <button type="button" class="ws-search-result" role="listitem" data-result="${index}" ${result.kind === 'folder' ? 'disabled' : ''}>
        <span class="ws-search-path">${result.path}</span>
        <span class="ws-search-meta">${result.kind === 'content' ? `Line ${result.line}` : result.kind === 'folder' ? 'Folder' : 'File name'}</span>
        ${result.kind === 'content' ? html`<code class="ws-search-snippet">${result.snippet}</code>` : ''}
      </button>`)}`);
  }

  destroy() {
    this.#off.forEach((off) => off());
  }
}
