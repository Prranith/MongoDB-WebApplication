/**
 * SnapshotSource: a read-only copy of a folder chosen with
 * <input webkitdirectory>, for browsers without the File System Access API.
 * Files are read from the File objects the picker returned; nothing is
 * written anywhere (copy it into the browser workspace to edit).
 */
import { classifyImport } from '../../domain/archive-entries.js';
import { normalizePath } from '../../domain/paths.js';
import { FileTree } from '../../domain/file-tree.js';
import { ReadOnlySourceError } from './file-source.js';
import { MAX_FOLDER_FILES, readEntry } from './local-folder-source.js';

/** @implements {import('./file-source.js').FileSource} */
export class SnapshotSource {
  kind = 'snapshot';
  writable = false;
  sessionKey = 'session:snapshot';
  truncated = false;

  #name;
  #files;
  #byPath = new Map();

  /**
   * @param {string} name                                folder name
   * @param {Array<{path: string, file: File|Blob}>} files  paths relative to the folder
   */
  constructor(name, files) {
    this.#name = name || 'folder';
    this.#files = files;
  }

  get label() { return this.#name; }

  async load() {
    const entries = [];
    this.#byPath.clear();
    for (const { path: raw, file } of this.#files) {
      if (this.#byPath.size >= MAX_FOLDER_FILES) { this.truncated = true; break; }
      const verdict = classifyImport(raw, file.size);
      const tooLarge = !verdict.keep && verdict.reason.startsWith('larger'); // nothing is stored, so size does not matter
      if (!verdict.keep && !tooLarge) continue;
      const path = verdict.keep ? verdict.path : normalizePath(raw);
      this.#byPath.set(path, file);
      entries.push(await readEntry(path, file));
    }
    return new FileTree(entries);
  }

  /** Every file with its bytes (to copy the snapshot into the browser workspace). */
  entries() { return [...this.#byPath].map(([path, file]) => ({ path, file })); }

  save() { return true; }
  async apply() { throw new ReadOnlySourceError(this.#name); }
  async readBlob(path) { return this.#byPath.get(path) ?? null; }
  async writeBlob() { throw new ReadOnlySourceError(this.#name); }
}

/**
 * Turn the FileList of a webkitdirectory picker into {name, files}.
 * webkitRelativePath is "<folder>/<sub>/<file>"; the folder becomes the name.
 * @param {FileList|File[]} list
 */
export function snapshotFromFileList(list) {
  const files = [...list];
  const first = files[0]?.webkitRelativePath || files[0]?.name || '';
  const name = first.includes('/') ? first.split('/')[0] : 'folder';
  return {
    name,
    files: files.map((file) => {
      const rel = file.webkitRelativePath || file.name;
      return { path: rel.startsWith(`${name}/`) ? rel.slice(name.length + 1) : rel, file };
    }),
  };
}
