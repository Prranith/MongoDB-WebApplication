/**
 * LocalFolderSource: a folder on the user's disk, through the File System
 * Access API (FileSystemDirectoryHandle). load() reads the folder into a
 * FileTree (text files with their content, other files as binary entries);
 * every later change is written straight to disk. Disk operations run one
 * at a time, in order, so a create always lands before the write after it.
 */
import { isSkippedFolder } from '../../domain/archive-entries.js';
import { looksBinary, storageKind } from '../../domain/file-kinds.js';
import { FileTree } from '../../domain/file-tree.js';
import { basename, dirname, validateName } from '../../domain/paths.js';

export const MAX_FOLDER_FILES = 5000;
const SNIFF_BYTES = 8000;

/** @implements {import('./file-source.js').FileSource} */
export class LocalFolderSource {
  kind = 'local';
  writable = true;
  truncated = false;

  #root;
  #maxFiles;
  #queue = Promise.resolve();

  /**
   * @param {FileSystemDirectoryHandle} handle  permission must already be granted
   * @param {{maxFiles?: number}} [options]
   */
  constructor(handle, { maxFiles = MAX_FOLDER_FILES } = {}) {
    this.#root = handle;
    this.#maxFiles = maxFiles;
  }

  get handle() { return this.#root; }
  get label() { return this.#root.name; }
  get sessionKey() { return `session:local:${this.#root.name}`; }

  load() {
    return this.#enqueue(async () => {
      const state = { entries: [], files: 0, truncated: false };
      await this.#scan(this.#root, '', state);
      this.truncated = state.truncated;
      return new FileTree(state.entries);
    });
  }

  /** Write the text of the changed files. */
  save(tree, paths) {
    if (!paths.length) return true;
    return this.#enqueue(async () => {
      for (const path of paths) {
        const entry = tree.get(path);
        if (entry?.type === 'file' && !entry.binary) await this.#writeFile(path, entry.content);
      }
      return true;
    });
  }

  apply(change) {
    return this.#enqueue(async () => {
      if (Object.hasOwn(this.#changes, change.op)) await this.#changes[change.op](change);
    });
  }

  /** Tree change op -> how it is written to the folder. */
  #changes = {
    create: (change) => (change.type === 'folder'
      ? this.#directory(change.path, true)
      : this.#writeFile(change.path, change.content ?? '')),
    rename: (change) => this.#rename(change.from, change.to, change.type),
    remove: async (change) => {
      const parent = await this.#directory(dirname(change.path), false);
      await parent.removeEntry(basename(change.path), { recursive: change.type === 'folder' });
    },
  };

  readBlob(path) {
    return this.#enqueue(async () => {
      const parent = await this.#directory(dirname(path), false);
      const handle = await parent.getFileHandle(basename(path));
      return handle.getFile();
    });
  }

  writeBlob(path, blob) { return this.#enqueue(() => this.#writeFile(path, blob)); }

  #enqueue(task) {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => {});
    return run;
  }

  async #scan(directory, prefix, state) {
    for await (const [name, handle] of directory.entries()) {
      if (validateName(name)) continue;
      const path = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === 'directory') {
        if (isSkippedFolder(name)) continue;
        state.entries.push({ path, type: 'folder', expanded: false });
        await this.#scan(handle, path, state);
        if (state.truncated) return;
        continue;
      }
      if (state.files >= this.#maxFiles) {
        state.truncated = true;
        return;
      }
      state.files += 1;
      state.entries.push(await readEntry(path, await handle.getFile()));
    }
  }

  async #directory(path, create) {
    let current = this.#root;
    for (const part of String(path || '').split('/').filter(Boolean)) {
      current = await current.getDirectoryHandle(part, { create });
    }
    return current;
  }

  async #writeFile(path, data) {
    const parent = await this.#directory(dirname(path), true);
    const handle = await parent.getFileHandle(basename(path), { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(data);
    } finally {
      await writable.close();
    }
  }

  /** Rename in place: FileSystemHandle.move() where supported, else copy and delete. */
  async #rename(from, to, type) {
    const parent = await this.#directory(dirname(from), false);
    const source = type === 'folder' ? await parent.getDirectoryHandle(basename(from)) : await parent.getFileHandle(basename(from));
    if (typeof source.move === 'function') {
      try {
        await source.move(basename(to));
        return;
      } catch (error) {
        if (error?.name === 'NotAllowedError') throw error;
      }
    }
    const targetParent = await this.#directory(dirname(to), true);
    if (type === 'folder') {
      await copyDirectory(source, await targetParent.getDirectoryHandle(basename(to), { create: true }));
    } else {
      await copyFile(source, targetParent, basename(to));
    }
    await parent.removeEntry(basename(from), { recursive: type === 'folder' });
  }
}

/** One scanned file as a FileTree entry (text with content, or binary with size). */
export async function readEntry(path, file) {
  let kind = storageKind(path, file.size);
  if (kind === 'sniff') kind = looksBinary(new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer())) ? 'binary' : 'text';
  if (kind === 'binary') return { path, type: 'file', binary: true, size: file.size };
  return { path, type: 'file', content: await file.text() };
}

async function copyFile(source, targetParent, name) {
  const file = await source.getFile();
  const target = await targetParent.getFileHandle(name, { create: true });
  const writable = await target.createWritable();
  try {
    await writable.write(file);
  } finally {
    await writable.close();
  }
}

async function copyDirectory(source, target) {
  for await (const [name, entry] of source.entries()) {
    if (entry.kind === 'directory') await copyDirectory(entry, await target.getDirectoryHandle(name, { create: true }));
    else await copyFile(entry, target, name);
  }
}
