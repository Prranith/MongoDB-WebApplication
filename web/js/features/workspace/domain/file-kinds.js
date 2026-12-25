/**
 * What kind of content a file holds (pure): editable text, a previewable
 * binary (image, video, audio, PDF, PPTX), or another document the browser
 * cannot show. Decided by name and size; `looksBinary` sniffs bytes when the
 * name is not conclusive.
 */
import { extension } from './paths.js';

/** Text files larger than this open as a download card instead of an editor. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
/** Largest binary kept in browser storage (IndexedDB). */
export const MAX_BINARY_BYTES = 25 * 1024 * 1024;

const PREVIEW_BY_EXTENSION = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image', avif: 'image', ico: 'image',
  mp4: 'video', webm: 'video', ogv: 'video', mov: 'video', m4v: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', oga: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio',
  pdf: 'pdf',
  pptx: 'pptx',
  doc: 'document', docx: 'document', odt: 'document', ppt: 'document', odp: 'document', xls: 'document', xlsx: 'document',
  ods: 'document', rtf: 'document', pages: 'document', key: 'document', numbers: 'document',
};

const MIME_BY_EXTENSION = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  svg: 'image/svg+xml', avif: 'image/avif', ico: 'image/x-icon',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', m4v: 'video/mp4',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword', ppt: 'application/vnd.ms-powerpoint', xls: 'application/vnd.ms-excel',
  zip: 'application/zip',
};

/** Known binary formats without a preview (archives, executables, databases...). */
const OTHER_BINARY = new Set(['zip', 'gz', 'tgz', 'rar', '7z', 'tar', 'jar', 'war', 'class', 'exe', 'dll', 'so', 'dylib', 'o', 'a',
  'bin', 'dat', 'iso', 'dmg', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'psd', 'ai', 'sketch', 'fig', 'sqlite', 'sqlite3', 'db', 'db3',
  'pyc', 'wasm', 'apk', 'msi', 'heic', 'tif', 'tiff', 'raw', 'mkv', 'avi', 'wmv', 'flv', 'wma', 'mid', 'midi']);

const TEXT_EXTENSIONS = new Set(['txt', 'log', 'csv', 'tsv', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'pyw', 'pyi', 'java',
  'c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'cs', 'go', 'rs', 'swift', 'kt', 'kts', 'php', 'rb', 'dart', 'scala', 'lua', 'r', 'ex', 'exs',
  'zig', 'html', 'htm', 'css', 'scss', 'sass', 'less', 'json', 'jsonc', 'json5', 'xml', 'yaml', 'yml', 'md', 'markdown',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'sql', 'mongo', 'mongodb', 'graphql', 'gql', 'vue', 'svelte', 'toml', 'ini', 'env', 'asm',
  'gitignore', 'editorconfig', 'cfg', 'conf', 'properties', 'gradle', 'mk', 'cmake', 'tex', 'rst', 'adoc', 'ipynb', 'lock']);

const KIND_LABELS = { image: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF document', pptx: 'PowerPoint presentation',
  document: 'Document', binary: 'Binary file' };

/**
 * How the workspace shows a file.
 * @returns {'image'|'video'|'audio'|'pdf'|'pptx'|'document'|null} null for text (and unknown) files
 */
export const previewKindFor = (path) => PREVIEW_BY_EXTENSION[extension(path)] ?? null;

/** MIME type for a Blob or download ("application/octet-stream" when unknown). */
export const mimeFor = (path) => MIME_BY_EXTENSION[extension(path)] ?? 'application/octet-stream';

/** "5.0 KB", "1.2 MB" (binary units, one decimal from KB up). */
export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size.toFixed(1)} ${units[unit]}`;
}

/** Status-bar label for a binary file. */
export const kindLabel = (path) => KIND_LABELS[previewKindFor(path) ?? 'binary'];

/**
 * Decide how to store a file found in a folder, a drop or an archive.
 * @param {string} path
 * @param {number} size  bytes
 * @returns {'text'|'binary'|'sniff'}  sniff: unknown extension, look at the bytes (see looksBinary)
 */
export function storageKind(path, size = 0) {
  const ext = extension(path);
  if (PREVIEW_BY_EXTENSION[ext] || OTHER_BINARY.has(ext)) return 'binary';
  if (size > MAX_TEXT_BYTES) return 'binary';
  if (!ext || TEXT_EXTENSIONS.has(ext)) return 'text';
  return 'sniff';
}

/** True when the first bytes contain a NUL or too many control characters to be text. */
export function looksBinary(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  const length = Math.min(view.length, 8000);
  let control = 0;
  for (let i = 0; i < length; i += 1) {
    const byte = view[i];
    if (byte === 0) return true;
    if (byte < 7 || (byte > 13 && byte < 32 && byte !== 27)) control += 1;
  }
  return length > 0 && control / length > 0.1;
}
