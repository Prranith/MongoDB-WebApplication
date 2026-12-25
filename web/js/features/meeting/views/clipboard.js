/** Copy with feedback for the meeting dock. */
import { copyText } from '../../../ui/clipboard.js';
import { toast } from '../../../ui/toast.js';

/**
 * Copy and tell the user; when copying is impossible, show the text instead.
 * @param {string} text
 * @param {string} what e.g. "Meeting ID"
 */
export async function copyWithToast(text, what) {
  const copied = await copyText(text);
  toast(copied ? `${what} copied` : `${what}: ${text}`, { kind: copied ? 'success' : 'info', timeout: copied ? 2500 : 8000 });
}
