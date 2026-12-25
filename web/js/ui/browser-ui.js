/**
 * The browser implementation of the UiPort (contracts/ui.js).
 *
 * Pattern: Adapter over the toast, dialog and progress widgets. The
 * composition root (main.js) exposes it as ctx.ui.
 */
import { alertDialog, confirmDialog, promptDialog } from './dialog.js';
import { createProgressBar } from './progress.js';
import { toast, toastError } from './toast.js';

/** @type {import('../contracts/ui.js').UiPort} */
export const browserUi = Object.freeze({
  toast,
  toastError,
  confirm: confirmDialog,
  prompt: promptDialog,
  alert: alertDialog,
  progressBar: createProgressBar,
});
