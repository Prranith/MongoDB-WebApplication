/** Copy text to the clipboard, shared by features. */

/**
 * Uses the Clipboard API, falling back to a hidden textarea where it is
 * unavailable (plain http, older browsers).
 * @returns {Promise<boolean>} false when the browser refuses
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
    area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* unsupported */ }
    area.remove();
    return copied;
  }
}
