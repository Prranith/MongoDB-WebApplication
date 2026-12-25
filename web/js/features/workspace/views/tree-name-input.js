/**
 * The Explorer's inline name editor: an input in place of a row's name
 * (rename) or a new row under the target folder (create). Enter commits,
 * Escape cancels; a refused name keeps the input open with the reason.
 * The panel re-renders through `onFinish(selected)`, where `selected` is the
 * created/renamed path, or undefined when nothing changed.
 */
import { toast } from '../../../ui/toast.js';
import { TreeError } from '../domain/file-tree.js';
import { iconForPath } from '../domain/languages.js';
import { basename, joinPath } from '../domain/paths.js';

const INDENT_PX = 14;

/** What committing a name does, by edit kind (rename, or create a folder/file). */
const APPLY = Object.freeze({
  rename: (controller, edit, name) => controller.rename(edit.path, name).to,
  folder: (controller, edit, name) => controller.createFolder(joinPath(edit.parent, name)),
  file: (controller, edit, name) => controller.createFile(joinPath(edit.parent, name)),
});

export class TreeNameInput {
  #host;
  #controller;
  #onFinish;
  #edit = null;

  /**
   * @param {HTMLElement} host  the panel body (holds .ws-tree)
   * @param {{controller: import('../app/controller.js').WorkspaceController, onFinish: (selected?: string) => void}} deps
   */
  constructor(host, { controller, onFinish }) {
    this.#host = host;
    this.#controller = controller;
    this.#onFinish = onFinish;
  }

  get active() { return this.#edit !== null; }

  beginCreate(type, parent) { this.#edit = { mode: 'create', type, parent }; }
  beginRename(path) { this.#edit = { mode: 'rename', path }; }

  /** Put the input into the freshly rendered tree. */
  show() {
    const edit = this.#edit;
    const input = document.createElement('input');
    input.className = 'input ws-tree-input';
    input.spellcheck = false;
    input.setAttribute('aria-label', edit.mode === 'rename' ? 'New name' : `New ${edit.type} name`);
    if (edit.mode === 'rename') this.#showRename(edit, input);
    else this.#showCreate(edit, input);
  }

  onKey(event, input) {
    if (event.key === 'Enter') { event.preventDefault(); this.commit(input); }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.#finish(); }
  }

  commit(input) {
    const edit = this.#edit;
    if (!edit || input.dataset.busy) return;
    const name = input.value.trim();
    if (!name || (edit.mode === 'rename' && name === basename(edit.path))) {
      this.#finish();
      return;
    }
    input.dataset.busy = '1';
    try {
      this.#finish(APPLY[edit.mode === 'rename' ? 'rename' : edit.type](this.#controller, edit, name));
    } catch (error) {
      delete input.dataset.busy;
      if (!(error instanceof TreeError)) throw error;
      input.setAttribute('aria-invalid', 'true');
      input.title = error.message;
      toast(error.message, { kind: 'warning' });
      input.focus();
    }
  }

  #finish(selected) {
    this.#edit = null;
    this.#onFinish(selected);
  }

  #showRename(edit, input) {
    const row = this.#host.querySelector(`[data-row="${CSS.escape(edit.path)}"]`);
    if (!row) { this.#edit = null; return; }
    input.value = basename(edit.path);
    row.querySelector('.ws-tree-name').replaceWith(input);
    const dot = input.value.lastIndexOf('.');
    input.focus();
    input.setSelectionRange(0, dot > 0 && this.#controller.tree.isFile(edit.path) ? dot : input.value.length);
  }

  #showCreate(edit, input) {
    input.placeholder = edit.type === 'folder' ? 'Folder name' : 'File name, e.g. main.py, query.mongodb';
    const holder = document.createElement('div');
    holder.className = 'ws-tree-row ws-tree-new';
    holder.style.paddingLeft = `${10 + (edit.parent ? edit.parent.split('/').length : 0) * INDENT_PX + 16}px`;
    holder.innerHTML = `<img class="ws-file-icon" src="${iconForPath('', { folder: edit.type === 'folder' })}" alt=""/>`;
    holder.appendChild(input);
    const tree = this.#host.querySelector('.ws-tree');
    const parentRow = edit.parent && tree.querySelector(`[data-row="${CSS.escape(edit.parent)}"]`);
    if (parentRow) parentRow.after(holder);
    else tree.prepend(holder);
    input.focus();
  }
}
