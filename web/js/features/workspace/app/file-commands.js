/**
 * File commands (Command pattern): import, drop, export, download and the
 * local-folder actions, each a self-contained command with its menu label
 * and the message shown when it fails. They act on a `FileCommandContext`
 * (controller, source manager, archive and feedback ports), so they hold no
 * DOM and are tested with fakes. views/file-actions.js binds them to the
 * real pickers and toasts; menus and the palette read labels from here.
 */
import { CommandRegistry } from '../domain/command-registry.js';
import { basename } from '../domain/paths.js';

/**
 * @typedef {object} FileCommandContext
 * @property {import('./controller.js').WorkspaceController} controller
 * @property {import('./sources.js').SourceManager} sources
 * @property {{pickFiles: Function, readFiles: Function, readZip: Function, exportZip: Function, downloadBlob: Function}} archive
 * @property {{toast: (message: string, options?: object) => void,
 *             confirm: (title: string, body: string, options?: object) => Promise<boolean>}} feedback
 * @property {() => Date} [now]
 */

/**
 * @typedef {object} FileCommand
 * @property {string} id
 * @property {string} name      method name on the bound actions object
 * @property {string} label
 * @property {string} failure   toast text when it throws
 * @property {(context: FileCommandContext, ...args: any[]) => Promise<void>} execute
 */

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

export const importSummary = (created, skipped) => {
  const parts = [`Imported ${plural(created, 'file')}`];
  if (skipped) parts.push(`skipped ${skipped} (too large or unsupported)`);
  return parts.join(', ');
};

/** False (with a warning) when the active source is read-only. */
function writable({ controller, feedback }) {
  if (controller.source?.writable !== false) return true;
  feedback.toast(`"${controller.source.label}" is open read-only. Copy it into the browser workspace to add files.`, { kind: 'warning' });
  return false;
}

/** Store read files under `parent`, open the first one and report. */
async function importResult({ controller, feedback }, { files, skipped }, parent = '') {
  const created = await controller.importFiles(files, parent);
  if (created.length) controller.open(created[0]);
  feedback.toast(importSummary(created.length, skipped), { kind: created.length ? 'success' : 'warning' });
}

const zipName = (base, now) => `${base}-${now().toISOString().slice(0, 10)}.zip`;
const readBlobOf = (controller) => (path) => controller.readBlob(path);

/** @type {FileCommand[]} */
export const FILE_COMMANDS = [
  {
    id: 'file.import', name: 'importFiles', label: 'Import Files…', failure: 'Could not import the files',
    /** Pick files (text or binary), or one .zip which is unpacked. */
    async execute(context) {
      if (!writable(context)) return;
      const { archive } = context;
      const chosen = [...await archive.pickFiles({ multiple: true })];
      if (!chosen.length) return;
      if (chosen.length === 1 && /\.zip$/i.test(chosen[0].name)) await importResult(context, await archive.readZip(chosen[0]));
      else await importResult(context, await archive.readFiles(chosen));
    },
  },
  {
    id: 'file.importZip', name: 'importZip', label: 'Import ZIP…', failure: 'Could not read the ZIP file',
    async execute(context) {
      if (!writable(context)) return;
      const [file] = await context.archive.pickFiles({ accept: '.zip,application/zip', multiple: false });
      if (file) await importResult(context, await context.archive.readZip(file));
    },
  },
  {
    id: 'file.importDropped', name: 'importDropped', label: 'Import Dropped Files', failure: 'Could not import the dropped files',
    /** Files dropped on the explorer or the editor (from services/dropped-files.js). */
    async execute(context, dropped, parent = '') {
      if (!writable(context) || !dropped.length) return;
      await importResult(context, await context.archive.readFiles(dropped), parent);
    },
  },
  {
    id: 'file.exportZip', name: 'exportZip', label: 'Export Workspace as ZIP', failure: 'Could not create the ZIP file',
    async execute({ controller, archive, feedback, now = () => new Date() }) {
      if (!controller.tree.size) {
        feedback.toast('The workspace is empty; there is nothing to export.', { kind: 'warning' });
        return;
      }
      await controller.saveNow();
      const name = controller.source?.kind === 'browser' ? 'codeleaf-workspace' : controller.source.label;
      await archive.exportZip(controller.tree, zipName(name, now), { readBlob: readBlobOf(controller) });
    },
  },
  {
    id: 'file.download', name: 'download', label: 'Download', failure: 'Could not download',
    /** Download one file, or a folder as a .zip. */
    async execute({ controller, archive }, path) {
      const entry = controller.tree.get(path);
      if (!entry) return;
      if (entry.type === 'folder') {
        await controller.saveNow();
        await archive.exportZip(controller.tree, `${basename(path)}.zip`, { folder: entry.path, readBlob: readBlobOf(controller) });
        return;
      }
      const blob = await controller.readBlob(path);
      if (!blob) throw new Error('The contents of this file are not available.');
      archive.downloadBlob(blob, basename(path));
    },
  },
  {
    id: 'file.openFolder', name: 'openFolder', label: 'Open Folder…', failure: 'Could not open the folder',
    async execute({ controller, sources, feedback }) {
      if (!await sources.openFolder()) return;
      const { label, writable: canWrite } = controller.ui.get('source');
      feedback.toast(canWrite ? `Opened "${label}". Changes are saved to the folder.`
        : `Opened a read-only copy of "${label}". This browser cannot write to folders.`, { kind: 'success' });
    },
  },
  {
    id: 'file.reconnectFolder', name: 'reconnectFolder', label: 'Reconnect Folder', failure: 'Could not reconnect the folder',
    async execute({ sources, feedback }) {
      if (!await sources.reconnect()) feedback.toast('Access to the folder was not granted.', { kind: 'warning' });
    },
  },
  {
    id: 'file.forgetFolder', name: 'forgetFolder', label: 'Forget Folder', failure: 'Could not forget the folder',
    execute: ({ sources }) => sources.forgetFolder(),
  },
  {
    id: 'file.reloadFolder', name: 'reloadFolder', label: 'Reload Folder', failure: 'Could not read the folder again',
    execute: ({ sources }) => sources.reload(),
  },
  {
    id: 'file.closeFolder', name: 'closeFolder', label: 'Close Folder', failure: 'Could not close the folder',
    async execute({ controller, sources }) {
      if (controller.source?.kind === 'browser') return;
      await controller.saveNow();
      await sources.closeFolder();
    },
  },
  {
    id: 'file.copySnapshot', name: 'copySnapshot', label: 'Copy into Browser Workspace', failure: 'Could not copy the folder',
    async execute({ controller, sources, feedback }) {
      const { label } = controller.ui.get('source');
      const ok = await feedback.confirm('Copy into the browser workspace?',
        `The files of "${label}" are copied into this browser's workspace, where you can edit and run them. The folder on disk is not changed.`,
        { confirmLabel: 'Copy files' });
      if (!ok) return;
      const count = await sources.copySnapshotToBrowser();
      feedback.toast(`Copied ${plural(count, 'file')} into the browser workspace`, { kind: 'success' });
    },
  },
];

/** A registry holding the file commands. */
export const createFileCommandRegistry = () => new CommandRegistry(FILE_COMMANDS);

/**
 * The file actions views call, by method name (importFiles, download...),
 * plus `command(id)` for menu entries. A failing command is reported through
 * `report(error, failure)` and resolves to undefined instead of throwing.
 * @param {CommandRegistry} registry
 * @param {FileCommandContext} context
 * @param {(error: unknown, failure: string) => void} report
 */
export function bindFileCommands(registry, context, report) {
  const byId = registry.bind(context, async (command, run) => {
    try {
      return await run();
    } catch (error) {
      report(error, command.failure);
      return undefined;
    }
  });
  const actions = Object.fromEntries(registry.list().map((command) => [command.name, byId[command.id]]));
  /** Menu entry for a command: {id, label, run}. */
  actions.command = (id) => {
    const command = registry.get(id);
    return command ? { id: command.id, label: command.label, run: byId[command.id] } : null;
  };
  return actions;
}
