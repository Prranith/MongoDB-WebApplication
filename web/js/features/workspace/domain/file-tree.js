/**
 * The workspace's files and folders (pure model, no DOM, no storage).
 *
 * Entries are kept by path. Folders exist explicitly (so empty folders
 * survive) and implicitly (every parent of a file is created on demand).
 * A binary file (image, PDF...) has no text content: only its size; its
 * bytes stay with the FileSource (IndexedDB, or the folder on disk).
 */
import { basename, depthOf, dirname, isWithin, joinPath, normalizePath, rebase, validateName } from './paths.js';

export class TreeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TreeError';
  }
}

/** Demo files the old app seeded; never import them again. */
const LEGACY_DEMO_FILES = new Set(['01_find_paid.mongo', '02_aggregate_pipeline.mongo', 'kishor.mongo']);

const compareNames = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export class FileTree {
  /** @type {Map<string, {path: string, type: 'file'|'folder', content: string, expanded: boolean, binary: boolean, size: number}>} */
  #entries = new Map();

  /** @param {Array<{path: string, type?: string, content?: string, expanded?: boolean, binary?: boolean, size?: number}>} [entries] */
  constructor(entries = []) {
    for (const entry of entries) {
      const path = normalizePath(entry?.path);
      if (!path || path.split('/').some((part) => validateName(part))) continue;
      if (entry.type === 'folder') this.#ensureFolder(path, entry.expanded !== false);
      else this.#put(path, String(entry.content ?? ''), entry);
    }
  }

  /** Read the old app's stored array ({name, path, content, type, expanded}). */
  static fromLegacy(list) {
    if (!Array.isArray(list)) return new FileTree();
    return new FileTree(list.filter((item) => item && typeof item.path === 'string' && !LEGACY_DEMO_FILES.has(item.path)));
  }

  toJSON() {
    return [...this.#entries.values()].map((entry) => (entry.type === 'folder'
      ? { path: entry.path, type: 'folder', expanded: entry.expanded }
      : entry.binary ? { path: entry.path, type: 'file', binary: true, size: entry.size }
        : { path: entry.path, type: 'file', content: entry.content }));
  }

  get size() { return this.#entries.size; }
  get(path) { return this.#entries.get(normalizePath(path)) ?? null; }
  has(path) { return this.#entries.has(normalizePath(path)); }
  isFile(path) { return this.get(path)?.type === 'file'; }
  isBinary(path) { return Boolean(this.get(path)?.binary); }

  /** Every file entry, in tree order. */
  files() {
    return this.visibleRows({ all: true }).filter((row) => row.type === 'file').map((row) => this.get(row.path));
  }

  /**
   * Create a file; parent folders are created as needed.
   * @param {{binary?: boolean, size?: number}} [options]  binary: no text content, only its size
   */
  createFile(path, content = '', options = {}) {
    const target = this.#checkNew(path);
    this.#put(target, String(content), options);
    return this.get(target);
  }

  createFolder(path) {
    const target = this.#checkNew(path);
    this.#ensureFolder(target, true);
    return this.get(target);
  }

  /** Replace a file's content; returns true when it changed. */
  write(path, content) {
    const entry = this.get(path);
    if (!entry || entry.type !== 'file') throw new TreeError(`No file at ${path}`);
    if (entry.binary) throw new TreeError(`${basename(entry.path)} is a binary file and cannot be edited as text.`);
    const text = String(content ?? '');
    if (entry.content === text) return false;
    entry.content = text;
    return true;
  }

  /**
   * Rename a file or folder in place (same parent).
   * @returns {{from: string, to: string, moved: Array<{from: string, to: string}>}}
   */
  rename(path, newName) {
    const from = normalizePath(path);
    if (!this.has(from)) throw new TreeError(`Nothing at ${path}`);
    const problem = validateName(newName);
    if (problem) throw new TreeError(problem);
    const to = joinPath(dirname(from), newName);
    if (to === from) return { from, to, moved: [] };
    if (this.has(to)) throw new TreeError(`"${newName}" already exists here.`);
    const moved = [];
    const affected = [...this.#entries.values()].filter((entry) => isWithin(entry.path, from));
    affected.forEach((entry) => this.#entries.delete(entry.path));
    for (const entry of affected) {
      const next = rebase(entry.path, from, to);
      moved.push({ from: entry.path, to: next });
      this.#entries.set(next, { ...entry, path: next });
    }
    return { from, to, moved };
  }

  /** Delete a file or a folder with everything inside; returns the removed paths. */
  remove(path) {
    const target = normalizePath(path);
    const removed = [...this.#entries.keys()].filter((key) => isWithin(key, target));
    removed.forEach((key) => this.#entries.delete(key));
    return removed;
  }

  setExpanded(path, expanded) {
    const entry = this.get(path);
    if (entry?.type === 'folder') entry.expanded = Boolean(expanded);
  }

  toggle(path) {
    const entry = this.get(path);
    if (entry?.type === 'folder') entry.expanded = !entry.expanded;
  }

  collapseAll() {
    for (const entry of this.#entries.values()) if (entry.type === 'folder') entry.expanded = false;
  }

  /** Expand every folder above `path` so it becomes visible. */
  reveal(path) {
    let parent = dirname(path);
    while (parent) {
      this.setExpanded(parent, true);
      parent = dirname(parent);
    }
  }

  /**
   * Rows to draw: depth-first, folders before files, names in natural order.
   * Children of collapsed folders are skipped unless `all` is set.
   */
  visibleRows({ all = false } = {}) {
    const children = new Map();
    for (const entry of this.#entries.values()) {
      const parent = dirname(entry.path);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(entry);
    }
    const rows = [];
    const walk = (parent) => {
      const list = (children.get(parent) ?? []).sort((a, b) =>
        (a.type === b.type ? 0 : a.type === 'folder' ? -1 : 1) || compareNames(basename(a.path), basename(b.path)));
      for (const entry of list) {
        rows.push({ path: entry.path, name: basename(entry.path), type: entry.type, depth: depthOf(entry.path),
          expanded: entry.type === 'folder' ? entry.expanded : undefined });
        if (entry.type === 'folder' && (all || entry.expanded)) walk(entry.path);
      }
    };
    walk('');
    return rows;
  }

  /** A free name in `parent` based on `name`: "a.py", "a-2.py", "a-3.py"... */
  uniqueName(parent, name) {
    if (!this.has(joinPath(parent, name))) return name;
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let n = 2; ; n += 1) {
      const candidate = `${base}-${n}${ext}`;
      if (!this.has(joinPath(parent, candidate))) return candidate;
    }
  }

  #checkNew(path) {
    const target = normalizePath(path);
    if (!target) throw new TreeError('Enter a name.');
    for (const part of target.split('/')) {
      const problem = validateName(part);
      if (problem) throw new TreeError(problem);
    }
    if (this.has(target)) throw new TreeError(`"${basename(target)}" already exists here.`);
    const parent = dirname(target);
    if (parent && this.isFile(parent)) throw new TreeError(`"${parent}" is a file, not a folder.`);
    return target;
  }

  #put(path, content, { binary = false, size = 0 } = {}) {
    const parent = dirname(path);
    if (parent) this.#ensureFolder(parent, true);
    const isBinary = Boolean(binary);
    this.#entries.set(path, { path, type: 'file', content: isBinary ? '' : content, expanded: false, binary: isBinary,
      size: isBinary ? Math.max(0, Number(size) || 0) : 0 });
  }

  #ensureFolder(path, expanded) {
    const parent = dirname(path);
    if (parent) this.#ensureFolder(parent, true);
    const existing = this.#entries.get(path);
    if (existing) return;
    this.#entries.set(path, { path, type: 'folder', content: '', expanded, binary: false, size: 0 });
  }
}
