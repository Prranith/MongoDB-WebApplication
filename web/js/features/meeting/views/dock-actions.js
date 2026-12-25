/**
 * The dock's actions: the DOM-free dock commands bound to the browser UI
 * (toasts, confirm dialogs, clipboard, fullscreen) through an Adapter.
 */
import { createDockCommands } from '../controller/dock-commands.js';
import { copyWithToast } from './clipboard.js';
import { toastNotifier } from './notifier.js';

/** The UI port the dock commands use. */
export const dockUi = Object.freeze({
  ...toastNotifier,
  copy: (text, what) => copyWithToast(text, what),
  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => toastNotifier.message('Fullscreen is not available here', { kind: 'warning' }));
  },
});

/**
 * @param {import('../controller/meeting-call.js').MeetingCall} call  the real call (commands act on it)
 */
export function createDockActions(call) {
  return createDockCommands(call, dockUi);
}
