/**
 * The notification port the presenters use: a thin Adapter over the shared
 * UiPort (ui/browser-ui.js, also ctx.ui). Presenters receive it injected, so
 * they stay DOM-free and testable.
 */
import { browserUi } from '../../../ui/browser-ui.js';

/** @param {import('../../../contracts/ui.js').UiPort} ui */
export const createNotifier = (ui) => Object.freeze({
  /** @param {string} text @param {'info'|'success'|'warning'|'error'} [kind] */
  message: (text, kind = 'info') => ui.toast(text, { kind }),
  /** An error toast with the server's message, or `fallback`. */
  failure: (error, fallback) => ui.toastError(error, fallback),
});

export const toastNotifier = createNotifier(browserUi);
