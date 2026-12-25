/**
 * The editor region: decides what the active tab shows (the shared code
 * editor, a runner view such as the SQL notebook, a binary preview or the
 * empty state) and exposes the editor commands the page and the WorkbenchApi
 * use. It composes:
 *
 *   EditorToolbar     breadcrumb, view switch, tool toggles
 *   EditorDocuments   one CodeMirror document per file (undo never crosses files)
 *   FilePreview       binary files
 *   LineMarks         gutter markers
 *   EditorCommands    editing operations on the active document
 *   mountContribution runner views behind an error boundary
 */
import { html, on, render } from '../../../core/dom.js';
import { createCodeEditor, LANGUAGES, wordHint } from '../../../ui/code-editor.js';
import { mountContribution } from './contribution.js';
import { EditorCommands } from './editor-commands.js';
import { EditorDocuments } from './editor-documents.js';
import { EditorToolbar } from './editor-toolbar.js';
import { FilePreview } from './file-preview.js';
import { LineMarks } from './line-marks.js';

const EDITOR_MARKUP = html`
      <div class="ws-editor-toolbar"></div>
      <div class="ws-editor-body">
        <div class="ws-editor-host"></div>
        <div class="ws-view-host" hidden></div>
        <div class="ws-preview-host" hidden></div>
        <div class="ws-editor-empty" hidden>
          <strong>Open a file to start</strong>
          <span class="ws-editor-empty-copy">Pick a file in the Explorer, or create one. Files are saved in this browser.</span>
          <div class="ws-editor-empty-actions">
            <button type="button" class="btn btn-primary btn-sm" data-empty-action="new-file">New file</button>
            <button type="button" class="btn btn-secondary btn-sm" data-empty-action="import">Import files</button>
            <button type="button" class="btn btn-secondary btn-sm" data-empty-action="open-folder">Open folder</button>
          </div>
          <small>Ctrl+N new file · Ctrl+K commands · Ctrl+Enter run</small>
        </div>
      </div>`;

export class EditorArea {
  #host;
  #controller;
  #registry;
  #workbench;
  #editor;
  #toolbar;
  #docs = new EditorDocuments((content, mode) => new window.CodeMirror.Doc(content, mode));
  #marks;
  #preview;
  #commands;
  #binary = false;
  #path = null;
  #runner = null;
  #view = { id: null, unmount: null };
  #listeners = new Set();
  #off = [];

  /**
   * @param {HTMLElement} host
   * @param {{controller: import('../app/controller.js').WorkspaceController,
   *          registry: import('../domain/runner-registry.js').RunnerRegistry,
   *          workbench: object, onToolToggle: (id: string) => void, onAction: (action: string) => void}} deps
   */
  constructor(host, { controller, registry, workbench, onToolToggle, onAction }) {
    this.#host = host;
    this.#controller = controller;
    this.#registry = registry;
    this.#workbench = workbench;
    render(host, EDITOR_MARKUP);

    this.#toolbar = new EditorToolbar(host.querySelector('.ws-editor-toolbar'), {
      onView: (viewId) => { if (this.#path) controller.setView(this.#path, viewId); },
      onToolToggle,
    });
    this.#editor = createCodeEditor(host.querySelector('.ws-editor-host'), {
      language: 'plain',
      onChange: (value) => this.#onEditorChange(value),
      hint: (cm, language) => (this.#runner?.hint ?? wordHint)(cm, language),
      cmOptions: { gutters: [LineMarks.GUTTER, 'CodeMirror-linenumbers'] },
    });
    this.#marks = new LineMarks(this.#editor.cm);
    this.#commands = new EditorCommands({ editor: this.#editor, docs: this.#docs, controller,
      active: () => ({ path: this.#path, editing: this.#isEditing() }) });
    this.#preview = new FilePreview(host.querySelector('.ws-preview-host'), { load: (path) => controller.readBlob(path) });
    const notify = () => this.#notify();
    this.#editor.cm.on('cursorActivity', notify);
    this.#editor.cm.on('scroll', notify);

    this.#off.push(on(host, 'click', '[data-empty-action]', (_, button) => onAction(button.dataset.emptyAction)));
  }

  get editor() { return this.#editor; }
  get path() { return this.#path; }

  /** Show a file (or the empty state when path is null). */
  show(path) {
    const file = this.#controller.file(path);
    this.#unmountView();
    this.#path = file ? file.path : null;
    this.#runner = file && !file.readOnly ? this.#registry.runnerFor(file.path) : null;
    this.#binary = Boolean(file?.binary);
    const empty = !file;
    this.#host.querySelector('.ws-editor-empty').hidden = !empty;
    this.#host.classList.toggle('is-empty', empty);
    this.#toolbar.showFile(file);
    if (empty || this.#binary) {
      this.#setEditorVisible(false);
      this.#toolbar.showViews([], null);
      if (this.#binary) this.#preview.show(file);
      else this.#preview.clear();
      this.#notify();
      return;
    }
    this.#preview.clear();
    const language = LANGUAGES[file.language] ? file.language : 'plain';
    const doc = this.#docs.open(file, LANGUAGES[language].mode);
    if (this.#editor.cm.getDoc() !== doc) this.#editor.cm.swapDoc(doc);
    this.#editor.setLanguage(language);
    this.#editor.setReadOnly(file.readOnly);
    const viewId = this.#controller.viewFor(file.path);
    this.#toolbar.showViews(this.#runner?.views ?? [], viewId);
    if (viewId === 'editor') {
      this.#setEditorVisible(true);
    } else {
      this.#setEditorVisible(false);
      this.#mountView(viewId, file);
    }
    this.#notify();
  }

  /** Bring an open document in line with content changed elsewhere (notebook, API, history restore). */
  syncDoc(path, content) { this.#docs.sync(path, content); }

  renameDoc(from, to) {
    if (this.#docs.rename(from, to) && this.#path === from) this.#path = to;
  }

  dropDoc(path) { this.#docs.drop(path); }

  /** Copy for the empty state (where files are saved). */
  setEmptyCopy(text) { this.#host.querySelector('.ws-editor-empty-copy').textContent = text; }

  /** Forget every document (after switching accounts or file sources). */
  reset() {
    this.#preview.clear();
    this.#docs.clear();
    this.#editor.cm.swapDoc(this.#docs.blank());
    this.show(null);
  }

  /** Re-read the current file (its view or language may have changed). */
  refreshActive() { this.show(this.#path); }

  setTools(tools, openId) { this.#toolbar.showTools(tools, openId); }

  /** Font and indentation from the settings dialog. */
  applySettings({ fontFamily, fontSize, fontUnit, tabWidth }) {
    this.#host.style.setProperty('--ws-editor-font', `${fontFamily}, var(--mono)`);
    this.#host.style.setProperty('--ws-editor-size', `${fontSize}${fontUnit}`);
    this.#editor.cm.setOption('tabSize', tabWidth);
    this.#editor.cm.setOption('indentUnit', tabWidth);
    requestAnimationFrame(() => this.#editor.refresh());
  }

  // Editing the active document (EditorCommands).
  selection() { return this.#commands.selection(); }
  /** 0-based line where the selection starts (0 when nothing is selected). */
  selectionLine() { return this.#commands.selectionLine(); }
  insertText(text) { this.#commands.insertText(text); }
  /** Replace the whole active file as one undoable change. */
  replaceContent(text) { return this.#commands.replaceContent(text); }
  undo() { return this.#commands.undo(); }
  revealLine(line, column = 0) { this.#commands.revealLine(line, column); }
  markLines(owner, markers) { this.#marks.set(owner, markers); }
  /** Run a CodeMirror command (undo, redo, selectAll, toggleComment). */
  command(name) { this.#commands.command(name); }
  focus() { this.#commands.focus(); }
  refresh() { this.#editor.refresh(); }
  /** @returns {import('../../../core/context.js').WorkspaceSnapshot|null} */
  snapshot() { return this.#commands.snapshot(); }

  /** Cursor, scroll, edits and file switches; returns unsubscribe. */
  onActivity(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  destroy() {
    this.#unmountView();
    this.#preview.destroy();
    this.#toolbar.destroy();
    this.#off.forEach((off) => off());
    this.#listeners.clear();
    this.#editor.destroy();
  }

  #isEditing() {
    return Boolean(this.#path) && this.#view.id === null && !this.#binary;
  }

  #onEditorChange(value) {
    if (!this.#path || this.#controller.activeFile()?.readOnly) return;
    this.#controller.updateContent(this.#path, value, 'editor');
    this.#notify();
  }

  #notify() {
    for (const listener of [...this.#listeners]) listener();
  }

  #setEditorVisible(visible) {
    this.#host.querySelector('.ws-editor-host').hidden = !visible;
    if (visible) requestAnimationFrame(() => this.#editor.refresh());
  }

  #mountView(viewId, file) {
    const view = this.#runner?.views.find((v) => v.id === viewId);
    const host = this.#host.querySelector('.ws-view-host');
    host.hidden = false;
    host.replaceChildren();
    const unmount = mountContribution(host, (element) => view?.mount(element, { file, workbench: this.#workbench }), {
      name: `view "${viewId}"`,
      fallback: (element) => render(element, html`<p class="ws-empty">This view could not open. Switch back to the editor.</p>`),
    });
    this.#view = { id: viewId, unmount };
  }

  #unmountView() {
    const { unmount } = this.#view;
    this.#view = { id: null, unmount: null };
    unmount?.();
    const host = this.#host.querySelector('.ws-view-host');
    host.hidden = true;
    host.replaceChildren();
  }
}
