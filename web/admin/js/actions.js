/**
 * Running an operator action: optional confirmation, busy button, toast for
 * the result, then a follow-up (refresh) on success.
 */
import { confirmDialog } from '../../js/ui/dialog.js';
import { toast, toastError } from '../../js/ui/toast.js';

/**
 * @param {object} action
 * @param {() => Promise<*>} action.run         the API call
 * @param {string|((result: *) => string)} action.success  toast text on success
 * @param {{title: string, body?: string, confirmLabel?: string, danger?: boolean}} [action.confirm]
 * @param {HTMLButtonElement} [action.button]   disabled while running
 * @param {(result: *) => (void|Promise<void>)} [action.after]
 * @returns {Promise<boolean>} whether the action ran and succeeded
 */
export async function runAction({ run, success, confirm, button, after }) {
  if (confirm) {
    const ok = await confirmDialog(confirm.title, confirm.body ?? '', {
      confirmLabel: confirm.confirmLabel ?? 'Confirm', danger: confirm.danger ?? false,
    });
    if (!ok) return false;
  }
  if (button) button.disabled = true;
  try {
    const result = await run();
    toast(typeof success === 'function' ? success(result) : success, { kind: 'success' });
    await after?.(result);
    return true;
  } catch (error) {
    toastError(error);
    return false;
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

/** Run a background load and report failures as a toast instead of throwing. */
export async function quietly(promise) {
  try {
    return await promise;
  } catch (error) {
    if (error?.name !== 'AbortError') toastError(error);
    return undefined;
  }
}
