/**
 * The Monitor tab (view of ParticipantMonitor, presenters/participant-monitor.js,
 * MVP): who joined, their progress and proctoring flags, live. The mentor can
 * remove a student (keeping or zeroing the score), reinstate them, finish an
 * attempt for them, and read their answers. The presenter owns the state,
 * paging and the participant Commands; this file renders and wires events.
 */
import { debounce, html, on, render } from '../../../../core/dom.js';
import { flagCount } from '../../model/leaderboard.js';
import { timeAgo } from '../../model/time.js';
import { MONITOR_FILTERS, ParticipantMonitor } from '../../presenters/participant-monitor.js';
import { createPoller } from '../../services/poller.js';
import { openModal } from '../shared/modal.js';
import { openSubmissions } from '../shared/submission-viewer.js';
import { browserUi } from '../shared/ui-port.js';
import { withBusy } from '../shared/ui.js';

function stateChip(p) {
  if (p.removed) {
    const by = p.removed.by === 'mentor' ? 'by you' : p.removed.by === 'self' ? 'left' : 'by proctoring';
    return html`<span class="exam-chip exam-chip-ended" title="${p.removed.reason}">Removed ${by}${p.removed.keepScore ? ' · score kept' : ''}</span>`;
  }
  return p.finished ? html`<span class="exam-chip exam-chip-done">Finished</span>` : html`<span class="exam-chip exam-chip-live">Active</span>`;
}

function rowMarkup(p, live, now) {
  const flags = flagCount(p);
  return html`<tr class="${p.removed ? 'exam-row-removed' : ''}">
    <td><div class="exam-person">${p.name}</div><div class="muted exam-small">${[p.branch, p.section].filter(Boolean).join(' · ')}</div></td>
    <td class="mono">${p.rollNo}</td>
    <td>${p.score ?? 0}</td><td>${p.answered ?? 0}</td>
    <td class="${flags ? 'exam-flagged' : 'muted'}">${p.violations?.fullscreenExits ?? 0} / ${p.violations?.copyPasteAttempts ?? 0}</td>
    <td>${stateChip(p)}</td>
    <td class="muted exam-small">${p.lastSubmissionAt ? timeAgo(p.lastSubmissionAt, now) : `joined ${timeAgo(p.joinedAt, now)}`}</td>
    <td class="exam-row-actions">
      <button type="button" class="btn btn-ghost btn-sm" data-exam-mon="view" data-id="${p.studentId}">Answers</button>
      ${live && !p.removed && !p.finished ? html`<button type="button" class="btn btn-ghost btn-sm" data-exam-mon="finish" data-id="${p.studentId}">Finish</button>` : ''}
      ${p.removed ? html`<button type="button" class="btn btn-ghost btn-sm" data-exam-mon="reinstate" data-id="${p.studentId}">Reinstate</button>`
        : html`<button type="button" class="btn btn-ghost btn-sm exam-danger-text" data-exam-mon="remove" data-id="${p.studentId}">Remove</button>`}
    </td></tr>`;
}

/** Ask how to remove: resolves {keepScore} or null. */
function askRemoval(p) {
  return openModal({
    title: `Remove ${p.name}?`,
    body: html`<p class="muted">${p.name} (${p.rollNo}) can no longer answer. You can reinstate them later.</p>
      <div class="dialog-actions">
        <button type="button" class="btn btn-secondary" data-exam-modal-close>Cancel</button>
        <button type="button" class="btn btn-secondary" data-exam-remove="keep">Remove, keep score</button>
        <button type="button" class="btn btn-primary btn-danger" data-exam-remove="zero">Remove, score 0</button>
      </div>`,
    onMount(root, close) {
      return on(root, 'click', '[data-exam-remove]', (event, button) => close({ keepScore: button.dataset.examRemove === 'keep' }));
    },
  }).closed;
}

/**
 * @param {HTMLElement} host
 * @param {{app: object, getExam: () => object, questions: () => object[], onCounts?: (n: number) => void}} options
 * @returns {{destroy: () => void, refresh: () => void}}
 */
export function mountMonitor(host, { app, getExam, questions }) {
  const monitor = new ParticipantMonitor({ exams: app.exams, getExam, ui: browserUi });
  render(host, frameMarkup());
  const paint = () => { if (host.isConnected) paintMonitor(host, monitor); };
  const poller = createPoller((signal) => monitor.load(signal), { delay: () => monitor.pollDelay() });
  const offState = monitor.state.subscribe(paint);
  const offEvents = bindMonitorEvents(host, monitor, { poller, questions });
  poller.start();
  return {
    refresh: () => poller.poke(),
    destroy() {
      poller.stop();
      offState();
      offEvents.forEach((off) => off());
    },
  };
}

function frameMarkup() {
  return html`
    <div class="exam-monitor">
      <div class="exam-lb-tools">
        <div class="exam-filters" role="group" aria-label="Filter">${MONITOR_FILTERS.map(([value, label]) => html`
          <button type="button" class="exam-tab ${value === '' ? 'is-active' : ''}" data-exam-mon="filter" data-value="${value}">${label}</button>`)}</div>
        <input class="input exam-lb-search" type="search" placeholder="Search name or roll no" data-exam-mon="search" aria-label="Search participants">
        <span class="muted exam-small" data-exam-mon="count"></span>
      </div>
      <div class="exam-table-wrap" data-exam-mon="body"><p class="muted exam-lb-empty">Loading participants…</p></div>
      <div class="exam-lb-pager" data-exam-mon="more"></div>
    </div>`;
}

function paintMonitor(host, monitor) {
  const { items, total, error, nextCursor } = monitor.state.state;
  const rows = monitor.visible;
  const body = host.querySelector('[data-exam-mon="body"]');
  host.querySelector('[data-exam-mon="count"]').textContent = `${total} participant(s)`;
  if (error) body.innerHTML = html`<p class="exam-error-text">${error}</p>`;
  else if (!rows.length) body.innerHTML = html`<p class="muted exam-lb-empty">${items.length ? 'No one matches.' : 'No students yet. Share the room number or invite link.'}</p>`;
  else {
    const now = Date.now();
    const live = monitor.live;
    body.innerHTML = html`<table class="table exam-lb-table">
      <thead><tr><th>Name</th><th>Roll no</th><th>Score</th><th>Answered</th><th title="Fullscreen exits / paste attempts">Flags</th><th>Status</th><th>Activity</th><th></th></tr></thead>
      <tbody>${rows.map((p) => rowMarkup(p, live, now))}</tbody></table>`;
  }
  host.querySelector('[data-exam-mon="more"]').innerHTML = nextCursor
    ? html`<button type="button" class="btn btn-secondary btn-sm" data-exam-mon="more-btn">Load more</button>` : '';
}

function bindMonitorEvents(host, monitor, { poller, questions }) {
  const withParticipant = (handler) => (event, button) => {
    const p = monitor.find(button.dataset.id);
    if (p) handler(p, button);
  };
  const act = (button, name, p, choice) => withBusy(button, async () => {
    if (await monitor.act(name, p, choice)) poller.poke();
  });
  return [
    on(host, 'click', '[data-exam-mon="filter"]', (event, button) => {
      host.querySelectorAll('[data-exam-mon="filter"]').forEach((b) => b.classList.toggle('is-active', b === button));
      monitor.setFilter(button.dataset.value);
      poller.poke();
    }),
    on(host, 'input', '[data-exam-mon="search"]', debounce((event) => monitor.setSearch(event.target.value.trim()), 200)),
    on(host, 'click', '[data-exam-mon="view"]', withParticipant((p) => {
      openSubmissions({ row: p, questions: questions(), load: () => monitor.submissions(p) });
    })),
    on(host, 'click', '[data-exam-mon="remove"]', withParticipant(async (p, button) => {
      const choice = await askRemoval(p);
      if (choice) act(button, 'remove', p, choice);
    })),
    on(host, 'click', '[data-exam-mon="reinstate"]', withParticipant((p, button) => act(button, 'reinstate', p))),
    on(host, 'click', '[data-exam-mon="finish"]', withParticipant((p, button) => act(button, 'finish', p))),
    on(host, 'click', '[data-exam-mon="more-btn"]', (event, button) => withBusy(button, () => monitor.loadMore())),
  ];
}
