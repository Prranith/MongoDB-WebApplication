/**
 * The notification and confirmation ports the meeting presenters use: a thin
 * Adapter over the shared UiPort (ui/browser-ui.js, also ctx.ui), so
 * presenters stay DOM-free and testable.
 */
import { browserUi } from '../../../ui/browser-ui.js';

/** @param {import('../../../contracts/ui.js').UiPort} ui */
export const createNotifier = (ui) => Object.freeze({
  /** @param {string} text @param {{kind?: string, timeout?: number}} [options] */
  message: (text, options) => ui.toast(text, options),
  /** An error toast with the server's message, or `fallback`. */
  failure: (error, fallback) => ui.toastError(error, fallback),
  /** @returns {Promise<boolean>} */
  confirm: (title, body, options) => ui.confirm(title, body, options),
});

export const toastNotifier = createNotifier(browserUi);
