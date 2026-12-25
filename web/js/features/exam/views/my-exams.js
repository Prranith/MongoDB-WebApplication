/**
 * "Your exams" on the portal (view of MyExamsList, presenters/my-exams-list.js,
 * MVP): the signed-in mentor's exams from the server, filterable by status
 * and paged with "Show more". When the server cannot be reached it shows the
 * mentor rooms this browser remembers.
 */
import { html, on, render } from '../../../core/dom.js';
import { formatRoomId } from '../../../contracts/room-ids.js';
import { MINE_FILTERS, mineDetail } from '../model/my-exams.js';
import { formatWhen, timeAgo } from '../model/time.js';
import { MyExamsList } from '../presenters/my-exams-list.js';
import { loading, statusChip } from './shared/ui.js';
import { browserUi } from './shared/ui-port.js';

function entry(item) {
  return html`<li class="exam-mine-item">
    <a class="exam-mine-title" href="/exams/${item.roomId}">${item.title || 'Untitled exam'}</a>
    <span class="mono muted exam-small">${formatRoomId(item.roomId)}</span>
    ${item.status ? statusChip(item.status) : html`<span class="muted exam-small">remembered on this device</span>`}
    <span class="muted exam-small exam-mine-detail">${item.remembered ? `Opened ${timeAgo(new Date(item.savedAt).toISOString())}` : mineDetail(item, { formatWhen, timeAgo })}</span>
  </li>`;
}

function filters(current) {
  return html`<div class="exam-mine-filters" role="group" aria-label="Filter your exams">${MINE_FILTERS.map(([value, label]) => html`
    <button type="button" class="btn btn-ghost btn-sm ${value === current ? 'is-active' : ''}" aria-pressed="${value === current}"
            data-exam-mine="filter" data-value="${value}">${label}</button>`)}</div>`;
}

/**
 * Mount the section into `host`.
 * @param {import('../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {{onItems?: (items: object[]) => void}} [options]  told which rooms are listed (to de-duplicate "Recent rooms")
 * @returns {() => void} cleanup
 */
export function mountMyExams(app, host, { onItems = () => {} } = {}) {
  const list = new MyExamsList({ exams: app.exams, remembered: () => app.rooms.recent(app.user()?.id), ui: browserUi, onItems });
  const offState = list.state.subscribe(() => render(host, sectionMarkup(list)));
  const offs = [
    on(host, 'click', '[data-exam-mine="filter"]', (event, button) => list.setFilter(button.dataset.value)),
    on(host, 'click', '[data-exam-mine="more"]', (event, button) => {
      button.disabled = true;
      list.load({ more: true });
    }),
    on(host, 'click', '[data-exam-mine="retry"]', () => list.load()),
  ];
  list.load();
  return () => {
    list.destroy();
    offState();
    offs.forEach((off) => off());
  };
}

function sectionMarkup(list) {
  const { phase, total, filter } = list.state.state;
  return html`
    <section class="exam-portal-section exam-mine" aria-labelledby="exam-mine-title">
      <div class="exam-mine-head">
        <h2 class="exam-section-title" id="exam-mine-title">Your exams${phase === 'ready' ? html` <span class="muted exam-small">${total}</span>` : ''}</h2>
        ${filters(filter)}
      </div>
      <div data-exam-mine="body">${bodyMarkup(list)}</div>
    </section>`;
}

function bodyMarkup(list) {
  const { phase, error, items, filter, nextCursor } = list.state.state;
  if (phase === 'loading') return loading('Loading your exams…');
  if (phase === 'error') return html`<p class="exam-error-text">${error}</p>`;
  if (phase === 'offline') {
    const remembered = list.rememberedItems();
    return html`<p class="muted exam-small" data-exam-mine="offline">Could not reach the server. Showing the exams remembered on this device.
        <button type="button" class="btn btn-ghost btn-sm" data-exam-mine="retry">Try again</button></p>
      ${remembered.length ? html`<ul class="exam-mine-list">${remembered.map(entry)}</ul>` : ''}`;
  }
  if (!items.length) {
    return html`<p class="muted">${filter ? 'No exams with this status.' : html`You have not created an exam yet. <a href="/exams/new">Create one</a>.`}</p>`;
  }
  return html`<ul class="exam-mine-list">${items.map(entry)}</ul>
    ${nextCursor ? html`<button type="button" class="btn btn-secondary btn-sm" data-exam-mine="more">Show more</button>` : ''}`;
}
