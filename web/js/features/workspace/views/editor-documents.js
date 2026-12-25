/**
 * One CodeMirror document per open file, so switching tabs swaps documents
 * and undo history never crosses files. DOM-free: the document factory is
 * injected (CodeMirror.Doc in the browser).
 */

export class EditorDocuments {
  #docs = new Map();
  #createDoc;

  /** @param {(content: string, mode?: unknown) => object} createDoc */
  constructor(createDoc) {
    this.#createDoc = createDoc;
  }

  /** The document of `path`, or undefined. */
  get(path) { return this.#docs.get(path); }

  /** The document for a file, created on first use and brought in line with `file.content`. */
  open(file, mode) {
    let doc = this.#docs.get(file.path);
    if (!doc) {
      doc = this.#createDoc(file.content, mode);
      this.#docs.set(file.path, doc);
    } else if (doc.getValue() !== file.content) {
      doc.setValue(file.content);
    }
    return doc;
  }

  /** Follow content changed elsewhere (notebook, API, history restore). */
  sync(path, content) {
    const doc = this.#docs.get(path);
    if (doc && doc.getValue() !== content) doc.setValue(content);
  }

  /** @returns {boolean} whether `from` had a document */
  rename(from, to) {
    const doc = this.#docs.get(from);
    if (!doc) return false;
    this.#docs.delete(from);
    this.#docs.set(to, doc);
    return true;
  }

  drop(path) { this.#docs.delete(path); }
  clear() { this.#docs.clear(); }

  /** An empty document that belongs to no file (shown after a reset). */
  blank() { return this.#createDoc(''); }
}
