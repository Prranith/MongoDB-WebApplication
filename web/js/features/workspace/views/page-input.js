/**
 * Page-wide input for the workspace: files dropped on the editor, global
 * keyboard shortcuts, and the wording of storage state and failures. Each
 * binder returns its removers, so the page only collects and calls them.
 */
import { toast, toastError } from '../../../ui/toast.js';
import { eventKey } from '../app/commands.js';
import { filesFromDrop, isFileDrag } from '../services/dropped-files.js';

/** Files dropped on the editor go to the workspace root (or the active file's folder). */
export function bindEditorDrop(region, files) {
  const over = (event) => { if (isFileDrag(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } };
  const drop = (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    filesFromDrop(event.dataTransfer).then((dropped) => files.importDropped(dropped)).catch((error) => toastError(error));
  };
  region.addEventListener('dragover', over);
  region.addEventListener('drop', drop);
  return [() => region.removeEventListener('dragover', over), () => region.removeEventListener('drop', drop)];
}

/**
 * Global shortcuts (capture phase), except inside dialogs and local-key areas.
 * @param {{shortcuts: () => Map<string, object>, zoomKey: (event: KeyboardEvent) => boolean}} options
 */
export function bindShortcuts({ shortcuts, zoomKey }) {
  const onKey = (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.target?.closest?.('[data-ws-keys="local"], .dialog-backdrop')) return;
    if ((event.ctrlKey || event.metaKey) && zoomKey(event)) return;
    const command = shortcuts().get(eventKey(event).toUpperCase());
    if (!command || (command.enabled && !command.enabled())) return;
    event.preventDefault();
    event.stopPropagation();
    command.run();
  };
  document.addEventListener('keydown', onKey, true);
  return [() => document.removeEventListener('keydown', onKey, true)];
}

/** Flush pending saves when the page is hidden for good. */
export function bindPageHide(flush) {
  window.addEventListener('pagehide', flush);
  return [() => window.removeEventListener('pagehide', flush)];
}

/** Tell the person a save failed, and what to do about it. */
export function warnStorageFailed({ source, error } = {}) {
  const message = source === 'local'
    ? `Could not save to the folder: ${error?.message || 'access was refused'}. Use Reload in the Explorer to re-read it.`
    : error?.message || 'This browser refused to save the workspace (storage full?). Export a ZIP to keep your work.';
  toast(message, { kind: 'warning', timeout: 9000 });
}

/** Source kind -> its status bar label (the browser workspace names the account). */
const STORAGE_LABELS = Object.freeze({
  local: (label) => `Local folder · ${label}`,
  snapshot: (label) => `Read-only copy · ${label}`,
  browser: (label, user) => (user ? `Browser workspace · ${user.name || user.email || 'signed in'}` : 'Browser workspace · guest'),
});

/** The status bar's storage label for a source. */
export function storageLabel(kind, label, user) {
  return (Object.hasOwn(STORAGE_LABELS, kind) ? STORAGE_LABELS[kind] : STORAGE_LABELS.browser)(label, user);
}
