/**
 * FileSource: where the workspace's files live (Strategy). The controller,
 * tree and editor only ever see a FileTree; a source loads that tree and
 * persists the changes the controller has already applied to it.
 *
 *   BrowserFileSource   text in localStorage, binaries as Blobs in IndexedDB (per account)
 *   LocalFolderSource   a folder on disk through the File System Access API
 *   SnapshotSource      read-only copy of a folder picked with <input webkitdirectory>
 *
 * @typedef {object} FileSource
 * @property {'browser'|'local'|'snapshot'} kind
 * @property {string} label            shown in the explorer ("Browser workspace", the folder name)
 * @property {boolean} writable        false: every file opens read-only; create/rename/delete are refused
 * @property {string} sessionKey       where open tabs are remembered for this source
 * @property {boolean} [truncated]     set by load() when a folder had more files than are shown
 * @property {() => Promise<import('../../domain/file-tree.js').FileTree>} load
 * @property {(tree: object, paths: string[]) => boolean|Promise<boolean>} save
 *           persist the text of `paths` (changed files); the browser source stores the whole tree
 * @property {(change: SourceChange, tree: object) => Promise<void>} apply
 *           a structural change already made to the tree
 * @property {(path: string) => Promise<Blob|null>} readBlob     bytes of a binary file
 * @property {(path: string, blob: Blob) => Promise<void>} writeBlob
 * @property {() => void} [dispose]
 *
 * @typedef {{op: 'create', path: string, type: 'file'|'folder', content?: string}
 *         | {op: 'rename', from: string, to: string, type: 'file'|'folder', moved: Array<{from: string, to: string, binary: boolean}>}
 *         | {op: 'remove', path: string, type: 'file'|'folder', removed: string[]}} SourceChange
 */

/** Error for writes to a read-only source. */
export class ReadOnlySourceError extends Error {
  constructor(label) {
    super(`"${label}" is open read-only. Copy it into the browser workspace to edit it.`);
    this.name = 'ReadOnlySourceError';
  }
}

/** ui-friendly description of a source (what the explorer and status bar show). */
export const describeSource = (source) => (source
  ? { kind: source.kind, label: source.label, writable: source.writable, truncated: Boolean(source.truncated) }
  : { kind: 'browser', label: 'Browser workspace', writable: true, truncated: false });
