/**
 * Rules for importing files into the workspace (pure): which entries of a
 * ZIP, a drop or a file picker are kept, under which path, and whether they
 * are stored as text or as a binary Blob.
 */
import { MAX_BINARY_BYTES, storageKind } from './file-kinds.js';
import { normalizePath, validateName } from './paths.js';

/** Text goes to localStorage in the browser workspace, so it stays small. */
export const MAX_IMPORT_FILE_BYTES = 1024 * 1024;
export const MAX_IMPORT_FILES = 500;

const SKIP_FOLDERS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', '__MACOSX']);

/** True for folders never imported or scanned (dependencies, VCS data, build output). */
export const isSkippedFolder = (name) => SKIP_FOLDERS.has(name);

/** True for files the editor can open as text (decided by name; extension-less names count as text). */
export const isTextPath = (path) => storageKind(path) === 'text';

/**
 * Decide what to do with one entry.
 * @param {string} rawPath  path inside the archive or relative path from the picker
 * @param {number} size     bytes
 * @returns {{keep: true, path: string, kind: 'text'|'binary'|'sniff'}|{keep: false, reason: string}}
 *   sniff: unknown extension; the caller looks at the bytes (looksBinary) to choose text or binary
 */
export function classifyImport(rawPath, size) {
  const path = normalizePath(rawPath);
  if (!path) return { keep: false, reason: 'empty path' };
  const parts = path.split('/');
  if (parts.some((part) => SKIP_FOLDERS.has(part))) return { keep: false, reason: 'skipped folder' };
  if (parts.some((part) => part === '..' || validateName(part))) return { keep: false, reason: 'unsupported name' };
  const kind = storageKind(path, size);
  if (kind === 'binary') {
    return size > MAX_BINARY_BYTES ? { keep: false, reason: 'larger than 25 MB' } : { keep: true, path, kind };
  }
  if (size > MAX_IMPORT_FILE_BYTES) return { keep: false, reason: 'larger than 1 MB' };
  return { keep: true, path, kind };
}

/** Drop a single top-level folder shared by every path ("project/a.py" -> "a.py"). */
export function stripCommonRoot(paths) {
  if (paths.length < 2) return paths;
  const first = paths[0].split('/')[0];
  const shared = paths.every((p) => p.includes('/') && p.split('/')[0] === first);
  return shared ? paths.map((p) => p.slice(first.length + 1)) : paths;
}
