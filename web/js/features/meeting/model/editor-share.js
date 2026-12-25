/**
 * Editor sharing as data. The sharer turns workspace snapshots into wire
 * snapshots (content omitted when unchanged, so cursor and scroll moves stay
 * cheap); viewers validate what arrives and fold partial snapshots into the
 * last full one.
 *
 * @typedef {object} WireSnapshot
 * @property {number} seq
 * @property {string} fileName
 * @property {string} language
 * @property {string} [content]      omitted when unchanged since the last full snapshot
 * @property {string} contentHash
 * @property {boolean} truncated
 * @property {{line: number, ch: number}} cursor
 * @property {{top: number, left: number}} scroll
 */

export const MAX_SHARED_CHARS = 500_000;
const KNOWN_LANGUAGES = new Set(['python', 'c', 'cpp', 'java', 'javascript', 'sql', 'mongodb', 'json', 'plain']);

/** FNV-1a hash of a string, as hex. */
export function hashText(text) {
  let hash = 2166136261;
  const value = String(text ?? '');
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

const int = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.trunc(Number(value))) : 0);
const num = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);

/**
 * Builds wire snapshots on the sharer's side and remembers what it sent.
 */
export class SnapshotEncoder {
  #seq = 0;
  #lastHash = '';
  #lastSignature = '';

  /**
   * @param {import('../../../core/context.js').WorkspaceSnapshot|null} snapshot
   * @param {{full?: boolean}} [options] full: always include the content
   * @returns {WireSnapshot|null} null when nothing changed (and not full)
   */
  encode(snapshot, { full = false } = {}) {
    const source = snapshot ?? { fileName: '', language: 'plain', content: '', cursor: {}, scroll: {} };
    const raw = String(source.content ?? '');
    const content = raw.slice(0, MAX_SHARED_CHARS);
    const contentHash = hashText(content);
    const wire = {
      seq: 0,
      fileName: String(source.fileName || (snapshot ? 'Untitled' : '')).slice(0, 200),
      language: KNOWN_LANGUAGES.has(source.language) ? source.language : 'plain',
      contentHash,
      truncated: raw.length > MAX_SHARED_CHARS,
      cursor: { line: int(source.cursor?.line), ch: int(source.cursor?.ch) },
      scroll: { top: num(source.scroll?.top), left: num(source.scroll?.left) },
    };
    const signature = [wire.fileName, wire.language, contentHash, wire.cursor.line, wire.cursor.ch,
      Math.round(wire.scroll.top), Math.round(wire.scroll.left)].join('|');
    if (!full && signature === this.#lastSignature) return null;
    this.#lastSignature = signature;
    this.#seq += 1;
    wire.seq = this.#seq;
    if (full || contentHash !== this.#lastHash) {
      wire.content = content;
      this.#lastHash = contentHash;
    }
    return wire;
  }

  reset() {
    this.#seq = 0;
    this.#lastHash = '';
    this.#lastSignature = '';
  }
}

/**
 * Validate an incoming snapshot; null when it is not one.
 * @param {*} data
 * @returns {WireSnapshot|null}
 */
export function parseWireSnapshot(data) {
  if (!data || typeof data !== 'object' || typeof data.contentHash !== 'string') return null;
  const snapshot = {
    seq: int(data.seq),
    fileName: typeof data.fileName === 'string' ? data.fileName.slice(0, 200) : '',
    language: KNOWN_LANGUAGES.has(data.language) ? data.language : 'plain',
    contentHash: data.contentHash.slice(0, 16),
    truncated: Boolean(data.truncated),
    cursor: { line: int(data.cursor?.line), ch: int(data.cursor?.ch) },
    scroll: { top: num(data.scroll?.top), left: num(data.scroll?.left) },
  };
  if (typeof data.content === 'string') snapshot.content = data.content.slice(0, MAX_SHARED_CHARS);
  return snapshot;
}

/**
 * Fold an incoming snapshot into the viewer's current view.
 * @param {(WireSnapshot & {content: string})|null} current
 * @param {WireSnapshot} incoming
 * @returns {{view: (WireSnapshot & {content: string})|null, needsFull: boolean, stale: boolean}}
 *   needsFull: the content is missing and must be requested from the sharer
 */
export function applySnapshot(current, incoming) {
  if (current && incoming.seq && current.seq && incoming.seq <= current.seq && incoming.content === undefined) {
    return { view: current, needsFull: false, stale: true };
  }
  if (typeof incoming.content === 'string') {
    return { view: { ...incoming, content: incoming.content }, needsFull: false, stale: false };
  }
  if (current && current.contentHash === incoming.contentHash) {
    return { view: { ...incoming, content: current.content }, needsFull: false, stale: false };
  }
  return { view: current, needsFull: true, stale: false };
}

/** "main.py · Python · 42 lines" style summary. */
export function describeSnapshot(view, languageLabel = (l) => l) {
  if (!view) return '';
  const lines = view.content ? view.content.split('\n').length : 1;
  const parts = [view.fileName || 'Untitled', languageLabel(view.language), `${lines} line${lines === 1 ? '' : 's'}`];
  if (view.truncated) parts.push('preview truncated');
  return parts.join(' · ');
}
