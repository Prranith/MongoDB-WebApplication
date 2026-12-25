/**
 * The SQL notebooks of one feature instance: which notebook is mounted for a
 * file, and each file's session-only cell outputs (kept while the file is
 * closed and reopened, forgotten when its sandbox restarts or it is deleted).
 * Created once by the feature's setup and injected into every notebook.
 */
export class NotebookRegistry {
  #open = new Map();
  /** Map<path, Array<output|undefined>> */
  #outputs = new Map();

  get(path) { return this.#open.get(path) ?? null; }
  add(path, notebook) { this.#open.set(path, notebook); }
  delete(path, notebook) { if (this.#open.get(path) === notebook) this.#open.delete(path); }

  /** The file's cell outputs (a live array the notebook edits in place). */
  outputsFor(path) {
    if (!this.#outputs.has(path)) this.#outputs.set(path, []);
    return this.#outputs.get(path);
  }

  /** Drop the file's outputs without redrawing. */
  forgetOutputs(path) { this.#outputs.delete(path); }

  /** Forget outputs of a file (sandbox restarted, file deleted) and redraw its open notebook. */
  clearOutputs(path) { this.forgetOutputs(path); this.get(path)?.redrawOutputs(); }
}
