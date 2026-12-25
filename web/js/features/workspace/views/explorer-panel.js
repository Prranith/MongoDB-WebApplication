/**
 * Files panel: the workspace tree (browser storage or a local folder) with
 * inline create/rename, a context menu, drag-and-drop import, and
 * import/export/open-folder actions in the panel header.
 */
import { html, on, raw, render } from '../../../core/dom.js';
import { confirmDialog } from '../../../ui/dialog.js';
import { toast, toastError } from '../../../ui/toast.js';
import { iconForPath } from '../domain/languages.js';
import { dirname } from '../domain/paths.js';
import { filesFromDrop, isFileDrag } from '../services/dropped-files.js';
import { openContextMenu } from './context-menu.js';
import { ICONS, NEW_FILE_ICON, NEW_FOLDER_ICON } from './icons.js';
import { sourceBanner } from './source-banner.js';
import { TreeNameInput } from './tree-name-input.js';

const INDENT_PX = 14;

/** One tree row: chevron (folders), icon, name and the unsaved dot. */
const rowMarkup = (row, { active, dirty }) => html`
            <div class="ws-tree-row${active ? ' is-active' : ''}" role="treeitem" tabindex="0"
                 data-row="${row.path}" style="padding-left:${10 + row.depth * INDENT_PX}px"
                 ${row.type === 'folder' ? raw(`aria-expanded="${row.expanded}"`) : ''} title="${row.path}">
              ${row.type === 'folder'
                ? html`<span class="ws-chevron${row.expanded ? ' is-open' : ''}" aria-hidden="true">${raw(ICONS.chevron)}</span>`
                : raw('<span class="ws-chevron-space" aria-hidden="true"></span>')}
              <img class="ws-file-icon" src="${iconForPath(row.path, { folder: row.type === 'folder', open: row.expanded })}" alt=""/>
              <span class="ws-tree-name">${row.name}</span>
              ${dirty ? raw('<span class="ws-dirty-dot" title="Saving…"></span>') : ''}
            </div>`;

/**
 * Drop files or folders on the tree (on a folder row: into that folder).
 * @returns {Array<() => void>} removers
 */
function bindTreeDrop(host, { tree, importDropped }) {
  const targetOf = (event) => {
    const path = event.target.closest?.('[data-row]')?.dataset.row;
    if (!path) return '';
    return tree().get(path)?.type === 'folder' ? path : dirname(path);
  };
  const over = (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    host.classList.add('is-drop-target');
  };
  const leave = (event) => { if (!host.contains(event.relatedTarget)) host.classList.remove('is-drop-target'); };
  const drop = (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    host.classList.remove('is-drop-target');
    const parent = targetOf(event);
    filesFromDrop(event.dataTransfer).then((files) => importDropped(files, parent)).catch((error) => toastError(error));
  };
  host.addEventListener('dragover', over);
  host.addEventListener('dragleave', leave);
  host.addEventListener('drop', drop);
  return [() => host.removeEventListener('dragover', over), () => host.removeEventListener('dragleave', leave),
    () => host.removeEventListener('drop', drop)];
}

export class ExplorerPanel {
  #host;
  #controller;
  #actions;
  #selected = null;
  #names;
  #off = [];

  /**
   * @param {HTMLElement} host
   * @param {{controller: import('../app/controller.js').WorkspaceController,
   *          actions: ReturnType<import('./file-actions.js').createFileActions>}} deps
   */
  constructor(host, { controller, actions }) {
    this.#host = host;
    this.#controller = controller;
    this.#actions = actions;
    this.#names = new TreeNameInput(host, { controller, onFinish: (selected) => {
      if (selected !== undefined) this.#selected = selected;
      this.render();
    } });
    this.#off.push(
      on(host, 'click', '[data-row]', (event, row) => this.#onRowClick(row.dataset.row)),
      on(host, 'contextmenu', '[data-row]', (event, row) => this.#onContextMenu(event, row.dataset.row)),
      on(host, 'keydown', '[data-row]', (event, row) => this.#onRowKey(event, row.dataset.row)),
      on(host, 'click', '[data-action]', (event, button) => { event.stopPropagation(); this.#onAction(button.dataset.action); }),
      on(host, 'click', '.ws-tree', (event) => { if (event.target.classList.contains('ws-tree')) this.#select(null); }),
      on(host, 'keydown', '.ws-tree-input', (event, input) => this.#names.onKey(event, input)),
      on(host, 'focusout', '.ws-tree-input', (_, input) => setTimeout(() => { if (input.isConnected) this.#names.commit(input); }, 120)),
      ...bindTreeDrop(host, { tree: () => this.#controller.tree, importDropped: (files, parent) => this.#actions.importDropped(files, parent) }),
    );
  }

  /** Buttons shown in the side panel header. */
  headerActions() {
    return html`
      <button type="button" class="ws-icon-button" data-action="new-file" title="New File" aria-label="New File"><img src="${NEW_FILE_ICON}" alt=""/></button>
      <button type="button" class="ws-icon-button" data-action="new-folder" title="New Folder" aria-label="New Folder"><img src="${NEW_FOLDER_ICON}" alt=""/></button>
      <button type="button" class="ws-icon-button" data-action="open-folder" title="Open a folder from your computer" aria-label="Open Folder">${raw(ICONS.folderOpen)}</button>
      <button type="button" class="ws-icon-button" data-action="import" title="Import files or a ZIP (or drop them here)" aria-label="Import">${raw(ICONS.upload)}</button>
      <button type="button" class="ws-icon-button" data-action="export" title="Export workspace as ZIP" aria-label="Export">${raw(ICONS.download)}</button>
      <button type="button" class="ws-icon-button" data-action="collapse" title="Collapse folders" aria-label="Collapse folders">${raw(ICONS.collapse)}</button>`;
  }

  /** Header actions live outside the panel body; route their clicks here. */
  bindHeader(headerHost) {
    this.#off.push(on(headerHost, 'click', '[data-action]', (event, button) => this.#onAction(button.dataset.action)));
  }

  render() {
    const rows = this.#controller.tree.visibleRows();
    const active = this.#controller.ui.get('active');
    const dirty = new Set(this.#controller.ui.get('dirty'));
    const account = this.#controller.accountId === 'guest' ? 'guest' : 'your account';
    const { source, reconnect } = this.#controller.ui.state;
    render(this.#host, html`
      <div class="ws-explorer">
        ${sourceBanner(source, reconnect, account)}
        ${rows.length ? '' : html`
          <div class="ws-empty">
            <strong>${source.kind === 'browser' ? 'No files yet' : 'This folder is empty'}</strong>
            <span>Create a file to start coding, open a folder from your computer, or drop files here.</span>
            ${source.writable ? html`<button type="button" class="btn btn-primary btn-sm" data-action="new-file">New file</button>` : ''}
            <button type="button" class="btn btn-secondary btn-sm" data-action="open-folder">Open folder</button>
            ${source.writable ? html`<button type="button" class="btn btn-secondary btn-sm" data-action="import">Import files</button>` : ''}
          </div>`}
        <div class="ws-tree" role="tree" aria-label="Files">
          ${rows.map((row) => rowMarkup(row, { active: row.path === active || row.path === this.#selected, dirty: dirty.has(row.path) }))}
        </div>
      </div>`);
    if (this.#names.active) this.#names.show();
  }

  /** Start creating a file or folder in the selected folder. */
  startCreate(type) {
    if (!this.#writable()) return;
    const parent = this.#targetFolder();
    this.#names.beginCreate(type, parent);
    if (parent) this.#controller.tree.setExpanded(parent, true);
    this.render();
  }

  startRename(path) {
    if (!this.#writable()) return;
    this.#names.beginRename(path);
    this.render();
  }

  destroy() {
    this.#off.forEach((off) => off());
  }

  #targetFolder() {
    const selected = this.#selected ?? this.#controller.ui.get('active');
    if (!selected || selected.startsWith('preview:')) return '';
    return this.#controller.tree.get(selected)?.type === 'folder' ? selected : dirname(selected);
  }

  #select(path) {
    this.#selected = path;
    this.render();
  }

  #onRowClick(path) {
    if (this.#names.active) return;
    this.#selected = path;
    if (this.#controller.tree.get(path)?.type === 'folder') this.#controller.toggleFolder(path);
    else this.#controller.open(path);
  }

  #onRowKey(event, path) {
    if (event.target.closest('.ws-tree-input')) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.#onRowClick(path); }
    else if (event.key === 'F2') { event.preventDefault(); this.startRename(path); }
    else if (event.key === 'Delete') { event.preventDefault(); this.#delete(path); }
  }

  #onContextMenu(event, path) {
    event.preventDefault();
    this.#selected = path;
    const isFolder = this.#controller.tree.get(path)?.type === 'folder';
    const writable = this.#controller.source?.writable !== false;
    openContextMenu({ x: event.clientX, y: event.clientY }, [
      ...(isFolder ? (writable ? [
        { label: 'New File…', run: () => this.startCreate('file') },
        { label: 'New Folder…', run: () => this.startCreate('folder') },
      ] : []) : [{ label: 'Open', run: () => this.#controller.open(path) }]),
      { label: isFolder ? 'Download as ZIP' : 'Download', run: () => this.#actions.download(path), separatorBefore: isFolder && writable },
      ...(writable ? [{ label: 'Rename…', run: () => this.startRename(path), separatorBefore: true }] : []),
      { label: 'Copy Path', run: () => navigator.clipboard?.writeText(path).then(() => toast('Path copied')).catch(() => {}) },
      ...(writable ? [{ label: 'Delete', run: () => this.#delete(path), danger: true, separatorBefore: true }] : []),
    ]);
  }

  async #delete(path) {
    if (!this.#writable()) return;
    const isFolder = this.#controller.tree.get(path)?.type === 'folder';
    const where = this.#controller.source?.kind === 'local' ? `the folder "${this.#controller.source.label}" on your disk` : 'this browser';
    const ok = await confirmDialog(`Delete ${isFolder ? 'folder' : 'file'}?`,
      `"${path}"${isFolder ? ' and everything inside it' : ''} will be removed from ${where}. This cannot be undone.`,
      { confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    this.#controller.remove(path);
    if (this.#selected === path) this.#selected = null;
  }

  #writable() {
    if (this.#controller.source?.writable !== false) return true;
    toast(`"${this.#controller.source.label}" is open read-only. Copy it into the browser workspace to edit it.`, { kind: 'warning' });
    return false;
  }

  #onAction(action) {
    const handlers = {
      'new-file': () => this.startCreate('file'),
      'new-folder': () => this.startCreate('folder'),
      import: () => this.#actions.importFiles(),
      export: () => this.#actions.exportZip(),
      collapse: () => this.#controller.collapseAll(),
      'open-folder': () => this.#actions.openFolder(),
      'close-folder': () => this.#actions.closeFolder(),
      'reload-folder': () => this.#actions.reloadFolder(),
      reconnect: () => this.#actions.reconnectFolder(),
      'forget-folder': () => this.#actions.forgetFolder(),
      'copy-snapshot': () => this.#actions.copySnapshot(),
    };
    Promise.resolve(handlers[action]?.()).catch((error) => toastError(error));
  }
}
