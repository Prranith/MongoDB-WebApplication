/**
 * `[media:<id>]` markers in a question's Markdown text: placing one at the
 * cursor (on its own paragraph) and removing every copy of one. DOM-free.
 */

/**
 * Insert a marker over the selection [start, end) of `text`.
 * @returns {string} the new text
 */
export function insertMediaMarker(text, start, end, mediaId) {
  const from = Math.min(start ?? text.length, text.length);
  const to = Math.max(Math.min(end ?? from, text.length), from);
  const before = text.slice(0, from);
  const after = text.slice(to);
  const marker = `${before && !before.endsWith('\n') ? '\n\n' : ''}[media:${mediaId}]${after && !after.startsWith('\n') ? '\n\n' : ''}`;
  return before + marker + after;
}

/** Remove every marker of `mediaId`, collapsing the blank lines left behind. */
export function removeMediaMarker(text, mediaId) {
  return text.split(`[media:${mediaId}]`).join('').replace(/\n{3,}/g, '\n\n');
}

/** Only image files (from a paste, a drop or a file picker). */
export const imageFiles = (list) => [...(list ?? [])].filter((file) => String(file?.type ?? '').startsWith('image/'));
