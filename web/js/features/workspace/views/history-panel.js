/** Run History panel: recent runs with status, timing, favourites and restore. */
import { formatDateTime, formatDuration, html, on, raw, render } from '../../../core/dom.js';
import { confirmDialog } from '../../../ui/dialog.js';
import { toast } from '../../../ui/toast.js';
import { basename } from '../domain/paths.js';
import { ICONS } from './icons.js';

export class HistoryPanel {
  #host;
  #controller;
  #filter = 'all';
  #off;

  /** @param {HTMLElement} host @param {{controller: import('../app/controller.js').WorkspaceController}} deps */
  constructor(host, { controller }) {
    this.#host = host;
    this.#controller = controller;
    this.#off = [
      on(host, 'click', '[data-run]', (event, item) => {
        if (!event.target.closest('[data-action]')) this.#restore(item.dataset.run);
      }),
      on(host, 'click', '[data-action]', (event, button) => this.#onAction(button.dataset.action, button.closest('[data-run]')?.dataset.run)),
    ];
  }

  headerActions() {
    return html`<button type="button" class="ws-icon-button" data-action="clear" title="Clear history" aria-label="Clear history">${raw(ICONS.trash)}</button>`;
  }

  bindHeader(headerHost) {
    this.#off.push(on(headerHost, 'click', '[data-action]', (_, button) => this.#onAction(button.dataset.action)));
  }

  render() {
    const all = this.#controller.history.list();
    const runs = this.#filter === 'favorites' ? all.filter((run) => run.favorite) : all;
    render(this.#host, html`
      <div class="ws-history">
        <div class="ws-segmented" role="group" aria-label="Filter runs">
          <button type="button" class="${this.#filter === 'all' ? 'is-active' : ''}" data-action="filter-all">All (${all.length})</button>
          <button type="button" class="${this.#filter === 'favorites' ? 'is-active' : ''}" data-action="filter-favorites">Starred</button>
        </div>
        ${runs.length ? '' : html`<p class="ws-empty">${all.length ? 'No starred runs yet.' : 'Runs you start appear here, newest first.'}</p>`}
        <ol class="ws-history-list">
          ${runs.map((run) => html`
            <li class="ws-history-item" data-run="${run.id}" tabindex="0" title="Open ${run.path} with this run's source">
              <div class="ws-history-top">
                <span class="ws-status-dot ${run.ok ? 'is-ok' : 'is-error'}" aria-label="${run.ok ? 'Succeeded' : 'Failed'}"></span>
                <span class="ws-history-file">${basename(run.path) || run.label}</span>
                <span class="badge">${run.label}</span>
                <button type="button" class="ws-star${run.favorite ? ' is-on' : ''}" data-action="favorite"
                        aria-label="${run.favorite ? 'Unstar' : 'Star'}" aria-pressed="${String(run.favorite)}">${raw(ICONS.star)}</button>
                <button type="button" class="ws-icon-button ws-history-remove" data-action="remove" aria-label="Remove from history">${raw(ICONS.close)}</button>
              </div>
              <code class="ws-history-source">${run.source.replace(/\s+/g, ' ').slice(0, 90)}</code>
              <div class="ws-history-meta">
                <span>${formatDuration(run.durationMs)}</span>
                ${run.count !== null ? html`<span>${run.count} result${run.count === 1 ? '' : 's'}</span>` : ''}
                ${run.ok ? '' : html`<span class="ws-history-status">${run.status}</span>`}
                <span>${formatDateTime(run.at, { dateStyle: 'short' })}</span>
              </div>
            </li>`)}
        </ol>
      </div>`);
  }

  destroy() {
    this.#off.forEach((off) => off());
  }

  /** Toolbar/row action -> handler (row actions receive the run id). */
  #actions = {
    'filter-all': () => this.#setFilter('all'),
    'filter-favorites': () => this.#setFilter('favorites'),
    favorite: (id) => { if (id) this.#controller.toggleFavorite(id); },
    remove: (id) => { if (id) this.#controller.removeRun(id); },
    clear: () => this.#clear(),
  };

  async #onAction(action, id) {
    if (Object.hasOwn(this.#actions, action)) await this.#actions[action](id);
  }

  #setFilter(filter) {
    this.#filter = filter;
    this.render();
  }

  async #clear() {
    if (!this.#controller.history.list().length) return;
    const ok = await confirmDialog('Clear run history?', 'Starred runs are kept.', { confirmLabel: 'Clear', danger: true });
    if (ok) this.#controller.clearHistory({ keepFavorites: true });
  }

  /** Open the file the run came from; offer to bring back the source that ran. */
  async #restore(id) {
    const run = this.#controller.history.get(id);
    if (!run) return;
    const file = this.#controller.file(run.path);
    if (!file) {
      const path = this.#controller.createUniqueFile(basename(run.path) || 'restored.txt', run.source);
      toast(`Restored the run into ${path}`, { kind: 'success' });
      return;
    }
    this.#controller.open(run.path);
    if (file.content === run.source) return;
    const replace = await confirmDialog('Restore this run?', `Replace the current contents of ${run.path} with the source from this run? You can undo it in the editor.`,
      { confirmLabel: 'Restore' });
    if (replace) this.#controller.events.emit('workbench:replace', { path: run.path, content: run.source });
  }
}
