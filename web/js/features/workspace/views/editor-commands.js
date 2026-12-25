/**
 * Editing operations on the active document of the shared code editor:
 * selection, insert/replace, undo, reveal, CodeMirror commands and the
 * snapshot shared with meetings. EditorArea (which decides what the tab
 * shows) delegates to this; `active()` tells it which file is shown and
 * whether the code editor is the visible view.
 */
export class EditorCommands {
  #editor;
  #docs;
  #controller;
  #active;

  /**
   * @param {{editor: object, docs: import('./editor-documents.js').EditorDocuments,
   *          controller: import('../app/controller.js').WorkspaceController,
   *          active: () => {path: string|null, editing: boolean}}} deps
   */
  constructor({ editor, docs, controller, active }) {
    this.#editor = editor;
    this.#docs = docs;
    this.#controller = controller;
    this.#active = active;
  }

  selection() { return this.#editing() ? this.#editor.cm.getSelection() : ''; }

  /** 0-based line where the selection starts (0 when nothing is selected). */
  selectionLine() {
    if (!this.#editing() || !this.#editor.cm.somethingSelected()) return 0;
    return this.#editor.cm.getCursor('from').line;
  }

  insertText(text) {
    if (!this.#editing()) return;
    this.#editor.cm.replaceSelection(text);
    this.#editor.focus();
  }

  /** Replace the whole active file as one undoable change. */
  replaceContent(text) {
    const { path } = this.#active();
    const doc = this.#docs.get(path);
    if (!doc || this.#controller.activeFile()?.readOnly) return false;
    const last = doc.lastLine();
    doc.replaceRange(text, { line: 0, ch: 0 }, { line: last, ch: doc.getLine(last).length }, '+replace');
    if (!this.#editing()) this.#controller.updateContent(path, text, 'api');
    return true;
  }

  undo() {
    const { path } = this.#active();
    const doc = this.#docs.get(path);
    if (!doc) return false;
    doc.undo();
    if (!this.#editing()) this.#controller.updateContent(path, doc.getValue(), 'api');
    return true;
  }

  revealLine(line, column = 0) {
    const { path } = this.#active();
    if (!path) return;
    if (this.#controller.viewFor(path) !== 'editor') this.#controller.setView(path, 'editor');
    const target = { line: Math.max(0, line - 1), ch: Math.max(0, column) };
    this.#editor.cm.setCursor(target);
    this.#editor.cm.scrollIntoView(target, 120);
    this.#editor.focus();
  }

  /** Run a CodeMirror command (undo, redo, selectAll, toggleComment). */
  command(name) {
    if (!this.#editing()) return;
    this.#editor.cm.execCommand(name);
    this.#editor.focus();
  }

  focus() { if (this.#editing()) this.#editor.focus(); }

  /** @returns {import('../../../core/context.js').WorkspaceSnapshot|null} */
  snapshot() {
    const file = this.#controller.file(this.#active().path);
    if (!file) return null;
    const cm = this.#editor.cm;
    const cursor = cm.getCursor();
    const scroll = cm.getScrollInfo();
    return { fileName: file.path, language: file.language, content: file.content,
      cursor: { line: cursor.line, ch: cursor.ch }, scroll: { top: scroll.top, left: scroll.left } };
  }

  #editing() { return this.#active().editing; }
}
