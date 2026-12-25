/**
 * The results table used by the mentor's Results tab, the live leaderboard
 * page and the offline archive viewer (view of LeaderboardBrowser,
 * presenters/leaderboard-browser.js, MVP). Data comes from a
 * LeaderboardSource, so live results (server paging) and archives
 * (in-memory paging) share one view.
 */
import { debounce, html, on, render } from '../../../../core/dom.js';
import { accuracy, flagCount, PAGE_SIZE, scorePercent } from '../../model/leaderboard.js';
import { timeAgo } from '../../model/time.js';
import { LeaderboardBrowser } from '../../presenters/leaderboard-browser.js';

const statusCell = (row) => {
  if (row.removed) return html`<span class="exam-chip exam-chip-ended" title="${row.removedReason || ''}">Removed</span>`;
  if (row.finished) return html`<span class="exam-chip exam-chip-done">Finished</span>`;
  return html`<span class="exam-chip exam-chip-waiting">In progress</span>`;
};

function rowMarkup(row, { maxScore, mentor, canView, now }) {
  const flags = flagCount(row);
  return html`
    <tr class="${row.removed ? 'exam-row-removed' : ''}">
      <td class="exam-rank exam-rank-${row.rank <= 3 ? row.rank : 'n'}">${row.rank}</td>
      <td><div class="exam-person">${row.name || '—'}</div><div class="muted exam-small">${[row.branch, row.section].filter(Boolean).join(' · ')}</div></td>
      <td class="mono">${row.rollNo || '—'}</td>
      <td class="exam-score-cell">
        <span class="exam-score">${row.score ?? 0}${maxScore ? html`<span class="muted"> / ${maxScore}</span>` : ''}</span>
        <span class="exam-score-bar" aria-hidden="true"><span style="width:${scorePercent(row.score, maxScore).toFixed(1)}%"></span></span>
      </td>
      <td>${row.answered ?? 0}</td>
      <td>${accuracy(row)}</td>
      ${mentor ? html`<td class="${flags ? 'exam-flagged' : 'muted'}" title="Fullscreen exits ${row.violations?.fullscreenExits ?? 0}, paste attempts ${row.violations?.copyPasteAttempts ?? 0}">${flags}</td>` : ''}
      <td>${statusCell(row)}</td>
      <td class="muted exam-small">${row.lastSubmissionAt ? timeAgo(row.lastSubmissionAt, now) : '—'}</td>
      ${canView ? html`<td><button class="btn btn-ghost btn-sm" data-exam-lb="view" data-student="${row.studentId}">Answers</button></td>` : ''}
    </tr>`;
}

/**
 * Mount the table into `host`.
 * @param {HTMLElement} host
 * @param {{source: import('../../presenters/leaderboard-browser.js').LeaderboardSource, mentor?: boolean,
 *          onView?: (row: object) => void, pageSize?: number}} options
 * @returns {{refresh: () => Promise<void>, rows: () => object[], query: () => object, destroy: () => void}}
 */
export function mountLeaderboard(host, { source, mentor = false, onView = null, pageSize = PAGE_SIZE }) {
  const browser = new LeaderboardBrowser({ source, pageSize });
  render(host, frameMarkup());
  const columns = { mentor, canView: Boolean(onView) };
  const offState = browser.state.watch(['loads'], () => { if (host.isConnected) paintTable(host, browser, columns); });
  const offEvents = bindTableEvents(host, browser, onView);
  host.querySelector('[data-exam-lb="body"]').innerHTML = html`<p class="muted exam-lb-empty">Loading results…</p>`;
  browser.refresh();
  return {
    refresh: () => browser.refresh(),
    rows: () => browser.rows(),
    query: () => browser.query(),
    destroy() {
      browser.destroy();
      offState();
      offEvents.forEach((off) => off());
    },
  };
}

function frameMarkup() {
  return html`
    <div class="exam-lb">
      <div class="exam-lb-tools">
        <input class="input exam-lb-search" type="search" placeholder="Search name, roll no, branch" aria-label="Search results" data-exam-lb="search">
        <label class="exam-lb-sort">Sort by
          <select class="select" data-exam-lb="sort"><option value="score">Score</option><option value="roll">Roll number</option></select>
        </label>
      </div>
      <div class="exam-table-wrap" data-exam-lb="body"></div>
      <div class="exam-lb-pager" data-exam-lb="pager"></div>
    </div>`;
}

function paintTable(host, browser, { mentor, canView }) {
  const { items, error, q, maxScore } = browser.state.state;
  const body = host.querySelector('[data-exam-lb="body"]');
  if (error) {
    body.innerHTML = html`<p class="exam-error-text">${error}</p>`;
  } else if (!items.length) {
    body.innerHTML = html`<p class="muted exam-lb-empty">${q ? 'No one matches that search.' : 'No results yet.'}</p>`;
  } else {
    const now = Date.now();
    body.innerHTML = html`<table class="table exam-lb-table">
      <thead><tr><th>#</th><th>Name</th><th>Roll no</th><th>Score</th><th>Answered</th><th>Accuracy</th>${mentor ? html`<th>Flags</th>` : ''}<th>Status</th><th>Last answer</th>${canView ? html`<th></th>` : ''}</tr></thead>
      <tbody>${items.map((row) => rowMarkup(row, { maxScore, mentor, canView, now }))}</tbody>
    </table>`;
  }
  host.querySelector('[data-exam-lb="pager"]').innerHTML = pagerMarkup(browser.range());
}

function pagerMarkup({ first, last, total, atStart, atEnd }) {
  return html`
    <span class="muted">${total ? `${first}–${last} of ${total}` : ''}</span>
    <span class="exam-lb-pages">
      <button class="btn btn-secondary btn-sm" data-exam-lb="first" ${atStart ? 'disabled' : ''}>First</button>
      <button class="btn btn-secondary btn-sm" data-exam-lb="prev" ${atStart ? 'disabled' : ''}>Previous</button>
      <button class="btn btn-secondary btn-sm" data-exam-lb="next" ${atEnd ? 'disabled' : ''}>Next</button>
      <button class="btn btn-secondary btn-sm" data-exam-lb="last" ${atEnd ? 'disabled' : ''}>Last</button>
    </span>`;
}

function bindTableEvents(host, browser, onView) {
  const search = debounce((value) => browser.search(value), 300);
  return [
    on(host, 'input', '[data-exam-lb="search"]', (event, input) => search(input.value)),
    on(host, 'change', '[data-exam-lb="sort"]', (event, select) => browser.sortBy(select.value)),
    on(host, 'click', '[data-exam-lb="first"]', () => browser.first()),
    on(host, 'click', '[data-exam-lb="prev"]', () => browser.previous()),
    on(host, 'click', '[data-exam-lb="next"]', () => browser.next()),
    on(host, 'click', '[data-exam-lb="last"]', () => browser.last()),
    on(host, 'click', '[data-exam-lb="view"]', (event, button) => {
      const row = browser.find(button.dataset.student);
      if (row) onView?.(row);
    }),
  ];
}
