/**
 * Line diff for previewing a suggested change (pure). Longest common
 * subsequence over lines, so an inserted line does not mark the rest of the
 * file as changed (the old preview compared line i with line i).
 */

export const MAX_DIFF_LINES = 1500;

/**
 * @typedef {{type: 'same'|'add'|'del', text: string, oldLine: number|null, newLine: number|null}} DiffRow
 * @typedef {{type: 'skip', count: number}} DiffGap
 */

/**
 * @param {string} before
 * @param {string} after
 * @returns {DiffRow[] | null} null when the files are too large to diff here
 */
export function lineDiff(before, after) {
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;

  // Trim the common prefix/suffix first: suggestions usually touch a few lines.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const rows = [];
  for (let k = 0; k < start; k += 1) rows.push({ type: 'same', text: a[k], oldLine: k + 1, newLine: k + 1 });
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && midA[i] === midB[j]) {
      rows.push({ type: 'same', text: midA[i], oldLine: start + i + 1, newLine: start + j + 1 });
      i += 1; j += 1;
    } else if (j < m && (i >= n || table[i][j + 1] > table[i + 1][j])) {
      rows.push({ type: 'add', text: midB[j], oldLine: null, newLine: start + j + 1 });
      j += 1;
    } else {
      rows.push({ type: 'del', text: midA[i], oldLine: start + i + 1, newLine: null });
      i += 1;
    }
  }
  for (let k = 0; k < a.length - endA; k += 1) {
    rows.push({ type: 'same', text: a[endA + k], oldLine: endA + k + 1, newLine: endB + k + 1 });
  }
  return rows;
}

/**
 * Keep `context` unchanged lines around changes; replace longer runs with gaps.
 * @param {DiffRow[]} rows
 * @returns {(DiffRow|DiffGap)[]}
 */
export function withContext(rows, context = 3) {
  const changed = rows.map((row) => row.type !== 'same');
  const keep = rows.map((_, index) => {
    for (let d = -context; d <= context; d += 1) if (changed[index + d]) return true;
    return false;
  });
  const out = [];
  let skipped = 0;
  rows.forEach((row, index) => {
    if (keep[index]) {
      if (skipped) out.push({ type: 'skip', count: skipped });
      skipped = 0;
      out.push(row);
    } else {
      skipped += 1;
    }
  });
  if (skipped) out.push({ type: 'skip', count: skipped });
  return out;
}

/** {added, removed} line counts. */
export function diffStats(rows) {
  return rows.reduce((acc, row) => {
    if (row.type === 'add') acc.added += 1;
    if (row.type === 'del') acc.removed += 1;
    return acc;
  }, { added: 0, removed: 0 });
}
