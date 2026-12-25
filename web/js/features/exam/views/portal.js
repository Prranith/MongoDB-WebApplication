/**
 * /exams — the exam portal: choose a role (mentor creates, student joins by
 * room number), continue the exam you were in, see "Your exams" (from the
 * server; this browser's memory when offline), reopen recent rooms, or open
 * an exam archive offline. Which rooms to offer lives in the PortalRooms
 * presenter; this file renders and wires events.
 */
import { html, on, render } from '../../../core/dom.js';
import { formatRoomId, isValidRoomId, normalizeRoomId } from '../../../contracts/room-ids.js';
import { formatTypedRoomId } from '../model/room-id.js';
import { timeAgo } from '../model/time.js';
import { PortalRooms } from '../presenters/portal-rooms.js';
import { mountMyExams } from './my-exams.js';
import { statusChip } from './shared/ui.js';

const ROLE_LABEL = { mentor: 'Mentoring', participant: 'Taking' };

/** The "join by room number" form, also used by /exams/join. */
export function joinByNumberForm({ value = '', autofocus = false } = {}) {
  return html`
    <form class="exam-join-number" data-exam-form="room-number" novalidate>
      <label class="field">
        <span class="field-label">Room number</span>
        <input class="input mono exam-room-input" name="room" inputmode="numeric" autocomplete="off"
               placeholder="123 4567 8901" value="${formatTypedRoomId(value) || value}" ${autofocus ? 'autofocus' : ''} aria-describedby="exam-room-error">
      </label>
      <p class="field-error" id="exam-room-error" data-exam-error hidden></p>
      <button class="btn btn-primary btn-block" type="submit">Join exam</button>
    </form>`;
}

/**
 * Wire the room number form(s) inside `host`.
 * @returns {() => void} cleanup
 */
export function bindJoinByNumber(app, host) {
  const offs = [
    on(host, 'input', '[data-exam-form="room-number"] input[name="room"]', (event, input) => {
      if (/^[\d\s]*$/.test(input.value)) input.value = formatTypedRoomId(input.value);
    }),
    on(host, 'submit', '[data-exam-form="room-number"]', (event, form) => {
      event.preventDefault();
      const value = form.elements.room.value;
      const error = form.querySelector('[data-exam-error]');
      if (!isValidRoomId(value)) {
        error.textContent = 'Enter the 11-digit room number your mentor shared, e.g. 123 4567 8901.';
        error.hidden = false;
        form.elements.room.focus();
        return;
      }
      app.navigate(`/exams/${normalizeRoomId(value)}`);
    }),
  ];
  return () => offs.forEach((off) => off());
}

function continueCard(entry, role, status) {
  return html`
    <a class="card exam-continue" href="/exams/${entry.roomId}">
      <span class="exam-continue-role">${ROLE_LABEL[role]}</span>
      <strong class="exam-continue-title">${entry.title || 'Exam'} <span class="mono muted">${formatRoomId(entry.roomId)}</span></strong>
      <span class="exam-continue-status">${status ? statusChip(status) : ''} <span class="muted">Continue →</span></span>
    </a>`;
}

function recentList(recent) {
  return (recent.length ? html`
    <section class="exam-portal-section">
      <h2 class="exam-section-title">Recent rooms</h2>
      <ul class="exam-recent">${recent.map((r) => html`
        <li><a href="/exams/${r.roomId}">${r.title || 'Exam'}</a>
          <span class="mono muted">${formatRoomId(r.roomId)}</span>
          <span class="muted exam-small">${ROLE_LABEL[r.role] ?? ''} · ${timeAgo(new Date(r.savedAt).toISOString())}</span></li>`)}
      </ul>
    </section>` : '');
}

/**
 * Mount the portal (view of PortalRooms, presenters/portal-rooms.js, MVP).
 * @param {import('../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 */
export function mountPortal(app, host, signal) {
  const rooms = new PortalRooms({ exams: app.exams, rooms: app.rooms, user: app.user });
  render(host, portalFrame());
  const slot = (name) => host.querySelector(`[data-exam-portal="${name}"]`);
  const paint = () => {
    if (signal.aborted) return;
    const active = rooms.active();
    render(slot('continue'), active.length
      ? html`<div class="exam-continue-row">${active.map(([role, entry, status]) => continueCard(entry, role, status))}</div>` : '');
    render(slot('recent'), recentList(rooms.recent()));
  };
  const mine = createMineSlot(app, slot('mine'), (items) => { rooms.setListed(items); paint(); });
  const update = () => {
    mine.sync();
    paint();
    rooms.refresh(signal).then((done) => { if (done) paint(); });
  };
  update();
  const offJoin = bindJoinByNumber(app, host);
  const stopWatch = app.watchUser(update);
  return () => {
    offJoin();
    stopWatch();
    mine.stop();
  };
}

/** "Your exams" for whoever is signed in: remounted only when the account changes. */
function createMineSlot(app, slot, onItems) {
  let stop = null;
  let mountedFor = null;
  return {
    sync() {
      const userId = app.user()?.id ?? null;
      if (userId === mountedFor && (stop || !userId)) return;
      mountedFor = userId;
      stop?.();
      stop = null;
      onItems([]);
      render(slot, '');
      if (userId) stop = mountMyExams(app, slot, { onItems });
    },
    stop: () => stop?.(),
  };
}

function portalFrame() {
  return html`
    <section class="exam-page exam-portal">
      <header class="exam-portal-head">
        <h1 class="exam-page-title">Exam portal</h1>
        <p class="muted">Build question papers, run proctored exams and follow the live leaderboard.</p>
      </header>
      <div data-exam-portal="continue"></div>
      <div class="exam-roles">
        <article class="card exam-role exam-role-mentor">
          <h2 class="exam-role-title">I'm a mentor</h2>
          <p class="muted">Create an exam with MCQ, coding and database questions, schedule it and watch results live.</p>
          <a class="btn btn-primary btn-block" href="/exams/new">Create an exam</a>
        </article>
        <article class="card exam-role exam-role-student">
          <h2 class="exam-role-title">I'm a student</h2>
          <p class="muted">Enter the room number from your mentor, or open the invite link they sent.</p>
          ${joinByNumberForm()}
        </article>
      </div>
      <div data-exam-portal="mine"></div>
      <div data-exam-portal="recent"></div>
      <p class="exam-portal-foot muted">Have an exam archive file? <a href="/exams/offline">Open it offline</a>.</p>
    </section>`;
}

/** /exams/join — just the room number form (old /joinexam). */
export function mountJoinByNumber(app, host, query = {}) {
  render(host, html`
    <section class="exam-page exam-narrow">
      <div class="card exam-card">
        <h1 class="exam-page-title">Join an exam</h1>
        <p class="muted">Enter the room number your mentor shared.</p>
        ${joinByNumberForm({ value: query.room ?? '', autofocus: true })}
      </div>
    </section>`);
  host.querySelector('input[name="room"]')?.focus();
  return bindJoinByNumber(app, host);
}
