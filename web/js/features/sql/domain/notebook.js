/**
 * SQL notebook cells (pure). A .sql file is split into cells on marker lines
 * (`-- %%`, `-- #%%` or `-- cell ...`); without markers, on top-level `;`.
 * Cells are written back with `-- %%` markers.
 */

const MARKER = /^\s*--\s*(?:#?%%|cell\b.*)$/i;
export const CELL_MARKER = '-- %%';

/** @returns {boolean} whether the source already uses cell markers */
export const hasMarkers = (source) => String(source ?? '').split(/\r?\n/).some((line) => MARKER.test(line));

/**
 * @param {string} source
 * @returns {string[]} at least one cell
 */
export function splitCells(source) {
  const text = String(source ?? '');
  if (!hasMarkers(text)) return splitStatements(text);
  const cells = [];
  let current = [];
  let seenMarker = false;
  for (const line of text.split(/\r?\n/)) {
    if (MARKER.test(line)) {
      // Text before the first marker is a cell only when it has content;
      // after a marker, an empty segment is a real (blank) cell.
      const body = current.join('\n').trim();
      if (seenMarker || body) cells.push(body);
      seenMarker = true;
      current = [];
    } else {
      current.push(line);
    }
  }
  cells.push(current.join('\n').trim());
  return cells;
}

/** Split on `;` outside quotes and comments, keeping each statement's `;`. */
export function splitStatements(source) {
  const cells = statementRanges(source).map(({ text }) => text);
  return cells.length ? cells : [''];
}

/**
 * Top-level statements with their 1-based start line.
 * @returns {{text: string, line: number}[]}
 */
export function statementRanges(source) {
  const text = String(source ?? '');
  const out = [];
  let start = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  const push = (end) => {
    const raw = text.slice(start, end);
    const body = raw.trim();
    if (body) {
      const lead = raw.length - raw.trimStart().length;
      out.push({ text: body, line: text.slice(0, start + lead).split('\n').length });
    }
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1] ?? '';
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && next === '/') { i += 1; blockComment = false; } continue; }
    if (quote) {
      if (ch === quote && next === quote) i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '-' && next === '-') lineComment = true;
    else if (ch === '/' && next === '*') blockComment = true;
    else if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === ';') { push(i + 1); start = i + 1; }
  }
  push(text.length);
  return out;
}

/** 1-based line where statement `number` (1-based) starts, or null. */
export function statementLine(source, number) {
  const code = statementRanges(source).filter(({ text }) => text.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/;/g, '').trim());
  return code[Number(number) - 1]?.line ?? null;
}

/** Cells back to file text. joinCells(splitCells(x)) is stable for marker files. */
export const joinCells = (cells) => cells.map((cell, i) => `${i ? `${CELL_MARKER}\n` : ''}${cell}`).join('\n\n');

/** Insert an empty cell at `index`. */
export function insertCell(cells, index) {
  const next = [...cells];
  next.splice(Math.max(0, Math.min(index, next.length)), 0, '');
  return next;
}

/** Remove the cell at `index` (a notebook always keeps one cell). */
export function removeCell(cells, index) {
  if (cells.length <= 1) return [''];
  return cells.filter((_, i) => i !== index);
}
