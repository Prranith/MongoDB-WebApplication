/**
 * ZIP export/import and plain file import for the workspace.
 * JSZip is fetched from the CDN only the first time it is needed.
 */
import { loadScript } from '../../../core/assets.js';
import { downloadBlob } from '../../../ui/files.js';
import { classifyImport, MAX_IMPORT_FILES, stripCommonRoot } from '../domain/archive-entries.js';
import { looksBinary, mimeFor } from '../domain/file-kinds.js';
import { isWithin } from '../domain/paths.js';

/** The shared browser pickers/downloads, so file-actions.js gets every archive tool from here. */
export { downloadBlob, pickFiles } from '../../../ui/files.js';

const JSZIP_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';

/** The JSZip constructor, loading the library on first use. */
export async function jszip() {
  await loadScript(JSZIP_URL);
  if (!window.JSZip) throw new Error('The ZIP library could not be loaded. Check your connection.');
  return window.JSZip;
}

/**
 * Download files and folders as a .zip (the whole tree, or one folder of it).
 * @param {import('../domain/file-tree.js').FileTree} tree
 * @param {string} fileName
 * @param {{folder?: string, readBlob: (path: string) => Promise<Blob|null>}} options
 *   folder: only this folder, with paths relative to it
 */
export async function exportZip(tree, fileName, { folder = '', readBlob }) {
  const JSZip = await jszip();
  const zip = new JSZip();
  const relative = (path) => (folder ? path.slice(folder.length + 1) : path);
  for (const entry of tree.toJSON()) {
    if (folder && (entry.path === folder || !isWithin(entry.path, folder))) continue;
    if (entry.type === 'folder') zip.folder(relative(entry.path));
    else if (entry.binary) {
      const blob = await readBlob(entry.path);
      if (blob) zip.file(relative(entry.path), blob);
    } else zip.file(relative(entry.path), entry.content);
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  downloadBlob(blob, fileName);
}

/**
 * Read files out of a .zip: text as content, binaries as Blobs.
 * @param {File} file
 * @returns {Promise<{files: Array<{path: string, content?: string, blob?: Blob}>, skipped: number}>}
 */
export async function readZip(file) {
  const JSZip = await jszip();
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const candidates = [];
  let skipped = 0;
  zip.forEach((relativePath, entry) => {
    if (entry.dir) return;
    // eslint-disable-next-line no-underscore-dangle
    const size = entry._data?.uncompressedSize ?? 0;
    const verdict = classifyImport(relativePath, size);
    if (verdict.keep && candidates.length < MAX_IMPORT_FILES) candidates.push({ ...verdict, entry });
    else skipped += 1;
  });
  const paths = stripCommonRoot(candidates.map((c) => c.path));
  const files = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const bytes = await candidates[i].entry.async('uint8array');
    files.push(toImport(paths[i], candidates[i].kind, new Blob([bytes], { type: mimeFor(paths[i]) }), bytes));
  }
  return { files: await Promise.all(files), skipped };
}

/**
 * Read files chosen with a picker or dropped on the workspace.
 * @param {Array<File|{file: File, path: string}>|FileList} list  a `path` overrides the file's name (folders in a drop)
 */
export async function readFiles(list) {
  const files = [];
  let skipped = 0;
  for (const item of [...list].slice(0, MAX_IMPORT_FILES)) {
    const file = item instanceof Blob ? item : item.file;
    const name = item instanceof Blob ? (file.webkitRelativePath || file.name) : item.path;
    const verdict = classifyImport(name, file.size);
    if (!verdict.keep) { skipped += 1; continue; }
    files.push(await toImport(verdict.path, verdict.kind, file));
  }
  skipped += Math.max(0, [...list].length - MAX_IMPORT_FILES);
  return { files, skipped };
}

/** One import entry: {path, content} for text, {path, blob} for binary (unknown types are sniffed). */
async function toImport(path, kind, blob, bytes = null) {
  let resolved = kind;
  if (resolved === 'sniff') resolved = looksBinary(bytes ?? new Uint8Array(await blob.slice(0, 8000).arrayBuffer())) ? 'binary' : 'text';
  return resolved === 'binary' ? { path, blob } : { path, content: await blob.text() };
}

