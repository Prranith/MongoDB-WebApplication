/**
 * Files dropped on the workspace, folders included (DataTransfer entries).
 * Entries must be taken synchronously inside the drop handler: call
 * filesFromDrop(event.dataTransfer) before awaiting anything else.
 */
import { isSkippedFolder, MAX_IMPORT_FILES } from '../domain/archive-entries.js';

/**
 * @param {DataTransfer} dataTransfer
 * @returns {Promise<Array<{path: string, file: File}>>}
 */
export function filesFromDrop(dataTransfer) {
  const entries = [...(dataTransfer?.items ?? [])]
    .filter((item) => item.kind === 'file')
    .map((item) => item.webkitGetAsEntry?.())
    .filter(Boolean);
  if (!entries.length) return Promise.resolve([...(dataTransfer?.files ?? [])].map((file) => ({ path: file.name, file })));
  return (async () => {
    const out = [];
    for (const entry of entries) await walk(entry, '', out);
    return out;
  })();
}

/** True when a drag carries files (not text or a tree row). */
export const isFileDrag = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');

async function walk(entry, prefix, out) {
  if (out.length >= MAX_IMPORT_FILES) return;
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    out.push({ path, file: await new Promise((resolve, reject) => entry.file(resolve, reject)) });
    return;
  }
  if (!entry.isDirectory || isSkippedFolder(entry.name)) return;
  const reader = entry.createReader();
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return;
    for (const child of batch) await walk(child, path, out);
  }
}
