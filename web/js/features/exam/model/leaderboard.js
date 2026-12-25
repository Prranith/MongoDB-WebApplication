/** Leaderboard rules shared by the live board and the offline archive (pure). */

export const PAGE_SIZE = 100;

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** "21A2" before "21A10"; rows without a roll number last. */
export function compareRoll(a, b) {
  const ra = String(a?.rollNo ?? '').trim();
  const rb = String(b?.rollNo ?? '').trim();
  const ma = !ra || ra === '-';
  const mb = !rb || rb === '-';
  if (ma || mb) return ma === mb ? 0 : ma ? 1 : -1;
  return collator.compare(ra, rb);
}

/** "75%" of answered questions that were fully correct, or "—". */
export const accuracy = (row) => (row.answered > 0 ? `${Math.round((row.correct / row.answered) * 100)}%` : '—');

export const flagCount = (row) => (row.violations?.fullscreenExits ?? 0) + (row.violations?.copyPasteAttempts ?? 0);

export const scorePercent = (score, max) => (max > 0 ? Math.max(0, Math.min(100, (Number(score) || 0) / max * 100)) : 0);

/**
 * Competition ranks (ties share a rank): score desc, then earlier last submission.
 * @param {object[]} rows {score, lastSubmissionAt, studentId}
 */
export function rankRows(rows) {
  const reached = (row) => {
    const at = Date.parse(row.lastSubmissionAt ?? '');
    return Number.isFinite(at) ? at : Infinity;
  };
  const sorted = [...rows].sort((a, b) => (b.score - a.score) || (reached(a) - reached(b))
    || String(a.studentId).localeCompare(String(b.studentId)));
  let rank = 0;
  let previous = null;
  return sorted.map((row, index) => {
    if (row.score !== previous) {
      rank = index + 1;
      previous = row.score;
    }
    return { ...row, rank };
  });
}

/**
 * One page of a locally held board, with the server's semantics.
 * @param {object[]} ranked  rows already ranked by score
 * @param {{sort?: 'score'|'roll', q?: string, offset?: number, limit?: number}} query
 */
export function pageRows(ranked, { sort = 'score', q = '', offset = 0, limit = PAGE_SIZE } = {}) {
  const needle = q.trim().toLowerCase();
  let rows = needle
    ? ranked.filter((r) => String(r.name ?? '').toLowerCase().includes(needle) || String(r.rollNo ?? '').toLowerCase().includes(needle))
    : ranked;
  if (sort === 'roll') rows = [...rows].sort(compareRoll);
  const total = rows.length;
  const start = Math.max(0, Math.min(offset, lastPageOffset(total, limit)));
  return { items: rows.slice(start, start + limit), total, offset: start, hasMore: start + limit < total };
}

/** The offset of the last page. */
export const lastPageOffset = (total, limit = PAGE_SIZE) => Math.max(0, Math.floor((Math.max(total, 1) - 1) / limit) * limit);

/** Spreadsheet rows for the results export. */
export function exportRows(rows, maxScore, { byScore = true } = {}) {
  return rows.map((row, index) => ({
    Rank: byScore && row.rank ? row.rank : index + 1,
    Name: row.name, 'Roll No': row.rollNo, Branch: row.branch, Section: row.section ?? '',
    Score: row.score, 'Max Score': maxScore,
    Percentage: maxScore > 0 ? `${Math.round((row.score / maxScore) * 100)}%` : '0%',
    Answered: row.answered, Correct: row.correct,
    'Fullscreen exits': row.violations?.fullscreenExits ?? '', 'Paste attempts': row.violations?.copyPasteAttempts ?? '',
    Status: row.removed ? `Removed (${row.removedReason || 'by mentor'})` : row.finished ? 'Finished' : 'In progress',
  }));
}
