/**
 * File and folder actions for the views: the commands of app/file-commands.js
 * bound to the real pickers, ZIP tools, dialogs and toasts (Command +
 * Registry). Views call them by name (`actions.importFiles()`); menus read
 * their labels through `actions.command(id)`.
 */
import { confirmDialog } from '../../../ui/dialog.js';
import { toast, toastError } from '../../../ui/toast.js';
import { bindFileCommands, createFileCommandRegistry } from '../app/file-commands.js';
import { downloadBlob, exportZip, pickFiles, readFiles, readZip } from '../services/archive.js';

const ARCHIVE = Object.freeze({ downloadBlob, exportZip, pickFiles, readFiles, readZip });
const FEEDBACK = Object.freeze({ toast, confirm: confirmDialog });

/**
 * @param {import('../app/controller.js').WorkspaceController} controller
 * @param {import('../app/sources.js').SourceManager} sources
 */
export function createFileActions(controller, sources) {
  return bindFileCommands(createFileCommandRegistry(), { controller, sources, archive: ARCHIVE, feedback: FEEDBACK },
    (error, failure) => toastError(error, failure));
}
