/**
 * The exam drawer's Participants tab (pure markup): a search box, paging and
 * the participant table, from ExamDetailPresenter's roster.
 */
import { ago, dash, num, when } from '../format.js';
import { h, pill, table } from '../ui.js';

/**
 * The searchable, paged roster (the search box survives page changes).
 * @param {import('../presenters/exam-detail.js').ExamDetailPresenter} exam
 */
export const rosterPanel = (exam) => h`<div class="toolbar">
    <input class="input grow" type="search" data-roster="q" value="${exam.roster.q}" placeholder="Search name or roll no" maxlength="80" aria-label="Search participants"/>
  </div>
  <div data-roster="panel">${rosterRows(exam)}</div>`;

/** Paging bar and the current page of participants. */
export function rosterRows(exam) {
  const { data } = exam.roster;
  const { page, pages } = exam.rosterPages();
  return h`<div class="toolbar"><span class="muted">${num(data.total)} students \u00b7 page ${page} of ${pages}</span>
      <span class="grow"></span>
      <button type="button" class="btn btn-sm" data-roster="prev" ${page <= 1 ? 'disabled' : ''}>\u2039 Prev</button>
      <button type="button" class="btn btn-sm" data-roster="next" ${page >= pages ? 'disabled' : ''}>Next \u203a</button></div>
    ${participants(data.participants ?? [])}`;
}

function participants(rows) {
  return table([
    { h: 'Student', f: (p) => h`<b>${dash(p.name)}</b><div class="muted small">${[p.rollNo, p.branch, p.section].filter(Boolean).join(' \u00b7 ')}</div>` },
    { h: 'Score', num: true, f: (p) => dash(p.score) },
    { h: 'Answered', num: true, f: (p) => `${num(p.answered)} (${num(p.correct)} correct)` },
    { h: 'State', f: (p) => state(p) },
    { h: 'Flags', f: (p) => flags(p.violations) },
    { h: 'Joined', f: (p) => when(p.joinedAt) },
    { h: 'Last answer', f: (p) => (p.lastSubmissionAt ? ago(p.lastSubmissionAt) : '\u2014') },
  ], rows, { empty: 'No students match.' });
}

function state(p) {
  if (p.removed) return h`${pill('removed', 'bad')} <span class="muted small">${p.removed.reason}${p.removed.by ? ` by ${p.removed.by}` : ''}</span>`;
  return p.finished ? pill('finished', '') : pill('writing', 'good');
}

function flags(v) {
  if (!v || (!v.fullscreenExits && !v.copyPasteAttempts)) return h`<span class="muted">\u2014</span>`;
  return pill(`${num(v.fullscreenExits)} exits \u00b7 ${num(v.copyPasteAttempts)} pastes`, 'warn');
}
