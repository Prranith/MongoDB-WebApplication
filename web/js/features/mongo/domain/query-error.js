/**
 * Explaining a failed query (pure): where it failed and a short code frame.
 */

/**
 * Location of a QUERY_FAILED error, relative to the editor.
 * @param {{line?: number, column?: number}} details 1-based, relative to the query sent
 * @param {number} [lineOffset] 0-based editor line where the sent query starts (selection runs)
 * @returns {{line: number, column: number} | null} 1-based editor position
 */
export function errorLocation(details, lineOffset = 0) {
  const line = Number(details?.line);
  if (!Number.isInteger(line) || line < 1) return null;
  const column = Number.isInteger(Number(details?.column)) && Number(details.column) > 0 ? Number(details.column) : 1;
  return { line: line + lineOffset, column };
}

/** The message without the "(line X, column Y)" suffix the server appends. */
export const cleanMessage = (message) => String(message ?? 'The query failed.').replace(/\s*\(line \d+, column \d+\)\s*$/, '');

/**
 * Lines around the failing one with a caret under the column.
 * @param {string} source the query that was sent
 * @param {{line: number, column: number}} at 1-based position in `source`
 * @returns {{number: number, text: string, current: boolean}[] & {caret?: number}}
 */
export function codeFrame(source, at, { context = 1 } = {}) {
  const lines = String(source ?? '').split('\n');
  if (!at || at.line < 1 || at.line > lines.length) return [];
  const first = Math.max(1, at.line - context);
  const last = Math.min(lines.length, at.line + context);
  const frame = [];
  for (let number = first; number <= last; number += 1) {
    frame.push({ number, text: lines[number - 1], current: number === at.line });
  }
  frame.caret = Math.min(Math.max(1, at.column), lines[at.line - 1].length + 1);
  return frame;
}

/** Friendly text for transport failures that are not query errors. */
export function describeFailure(error) {
  if (error?.name === 'AbortError') return { status: 'cancelled', message: 'Stopped.' };
  if (error?.isNetwork) return { status: 'unavailable', message: 'Could not reach the server. Check your connection and try again.' };
  if (error?.status === 429 || error?.code === 'RATE_LIMITED') return { status: 'rate_limited', message: error.message || 'Too many queries. Wait a moment and try again.' };
  if (error?.details?.reason === 'timeout') return { status: 'timeout', message: cleanMessage(error.message) || 'The query took too long and was stopped.' };
  if (error?.status === 422 || error?.code === 'VALIDATION_FAILED') return { status: 'invalid', message: error.message || 'The request was not valid.' };
  if (error?.status === 503) return { status: 'unavailable', message: error.message || 'The MongoDB playground is not available right now.' };
  return { status: 'error', message: error?.message || 'The query failed.' };
}
