/**
 * Line markers in the editor gutter (errors from a run, AI line notes).
 * Several owners can mark the same document; each owner replaces only its own.
 * Markers belong to a document, so they follow it across tab switches.
 */
const KIND_ORDER = { error: 0, warning: 1, info: 2 };

export class LineMarks {
  static GUTTER = 'ws-marks-gutter';

  #cm;
  /** @type {WeakMap<object, {owners: Map<string, object[]>, applied: object[]}>} */
  #state = new WeakMap();

  constructor(cm) {
    this.#cm = cm;
  }

  /**
   * @param {string} owner
   * @param {Array<{line: number, message?: string, kind?: 'error'|'warning'|'info'}>} markers  1-based lines
   */
  set(owner, markers) {
    const doc = this.#cm.getDoc();
    const state = this.#state.get(doc) ?? { owners: new Map(), applied: [] };
    this.#state.set(doc, state);
    if (markers.length) state.owners.set(owner, markers);
    else state.owners.delete(owner);
    this.#apply(doc, state);
  }

  #apply(doc, state) {
    for (const { handle, className } of state.applied) {
      doc.removeLineClass(handle, 'background', className);
      this.#cm.setGutterMarker(handle, LineMarks.GUTTER, null);
    }
    state.applied = [];
    const byLine = new Map();
    for (const markers of state.owners.values()) {
      for (const marker of markers) {
        const line = Math.floor(Number(marker.line)) - 1;
        if (!(line >= 0 && line < doc.lineCount())) continue;
        const list = byLine.get(line) ?? [];
        list.push(marker);
        byLine.set(line, list);
      }
    }
    for (const [line, list] of byLine) {
      const kind = list.map((m) => m.kind ?? 'info').sort((a, b) => KIND_ORDER[a] - KIND_ORDER[b])[0];
      const className = `ws-line-${kind}`;
      const handle = doc.addLineClass(line, 'background', className);
      const marker = document.createElement('span');
      marker.className = `ws-gutter-mark is-${kind}`;
      marker.title = list.map((m) => m.message).filter(Boolean).join('\n');
      marker.setAttribute('aria-label', marker.title || kind);
      this.#cm.setGutterMarker(line, LineMarks.GUTTER, marker);
      state.applied.push({ handle, className });
    }
  }
}
