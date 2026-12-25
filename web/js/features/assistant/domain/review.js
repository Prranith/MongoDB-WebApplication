/**
 * Review rules (pure): presets, request building and turning line notes into
 * editor markers.
 */

export const DEFAULT_INSTRUCTION = 'Review this code for bugs and suggest improvements.';

export const PRESETS = Object.freeze([
  { id: 'review', label: 'Review', instruction: 'Review this code for bugs and explain the highest-impact fixes.' },
  { id: 'explain', label: 'Explain', instruction: 'Explain this code clearly and suggest a simpler implementation.' },
  { id: 'optimize', label: 'Optimize', instruction: 'Optimize this code for correctness, clarity, and performance.' },
]);

export const MAX_INSTRUCTION_CHARS = 2000;

/**
 * @param {{path: string, name: string, content: string, language: string}} file
 * @param {{instruction?: string, autoFix?: boolean}} options
 */
export function buildRequest(file, { instruction = '', autoFix = false } = {}) {
  return {
    code: file.content,
    language: file.language || 'plain',
    filename: (file.name || file.path || 'Untitled').slice(0, 180),
    instruction: (instruction.trim() || DEFAULT_INSTRUCTION).slice(0, MAX_INSTRUCTION_CHARS),
    autoFix: Boolean(autoFix),
  };
}

/**
 * Split line notes into editor markers (valid lines) and general notes.
 * Tolerates plain strings (the old API) as well as {line, note} objects.
 * @param {Array<{line?: number|null, note?: string}|string>} notes
 * @param {number} lineCount lines in the reviewed file
 */
export function splitNotes(notes, lineCount) {
  const markers = [];
  const general = [];
  for (const raw of Array.isArray(notes) ? notes : []) {
    const note = typeof raw === 'string' ? { line: null, note: raw } : { line: raw?.line ?? null, note: String(raw?.note ?? '') };
    if (!note.note.trim()) continue;
    const line = Number(note.line);
    if (Number.isInteger(line) && line >= 1 && line <= lineCount) markers.push({ line, message: note.note, kind: 'info' });
    else general.push(note.note);
  }
  markers.sort((x, y) => x.line - y.line);
  return { markers, general };
}

/** Whether the corrected code is worth offering (present and different). */
export const hasCorrection = (original, corrected) => typeof corrected === 'string' && corrected.trim() !== '' && corrected !== original;
