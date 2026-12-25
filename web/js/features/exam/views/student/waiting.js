/**
 * The waiting room: the rules, the student's details and either a countdown
 * to a confirmed start or "waiting for the mentor". Polls the exam status and
 * moves on the moment the exam goes live (or ends, or the student is removed).
 */
import { html, render } from '../../../../core/dom.js';
import { formatRoomId } from '../../../../contracts/room-ids.js';
import { studentRules } from '../../model/settings.js';
import { countdownSegments } from '../../model/time.js';
import { WaitingRoom } from '../../presenters/waiting-room.js';
import { createPoller } from '../../services/poller.js';
import { statusChip } from '../shared/ui.js';

function countdownMarkup(state) {
  if (state.kind !== 'countdown') {
    return html`<div class="exam-wait-idle"><span class="exam-wait-dot" aria-hidden="true"></span><p>${state.message}</p></div>`;
  }
  const segments = countdownSegments(state.ms);
  return html`<div class="exam-countdown" role="timer" aria-live="off">
      ${segments.map(([value, unit]) => html`<span class="exam-countdown-seg"><strong class="mono">${value}</strong><span>${unit}</span></span>`)}
    </div><p class="muted">${state.message}</p>`;
}

const waitingMarkup = (exam) => {
  const me = exam.me ?? {};
  return html`
    <section class="exam-page exam-narrow exam-waiting">
      <div class="card exam-card">
        <div class="exam-join-head">
          <h1 class="exam-page-title">${exam.title}</h1>
          <div class="muted">Room <span class="mono">${exam.displayRoomId || formatRoomId(exam.roomId)}</span> ${statusChip(exam.status)}</div>
        </div>
        <div class="exam-wait-me">
          <strong>${me.name}</strong> <span class="mono muted">${me.rollNo}</span>
          <span class="muted">${[me.branch, me.section].filter(Boolean).join(' · ')}</span>
        </div>
        <div class="exam-wait-state" data-exam-wait="state" aria-live="polite"></div>
        <div class="exam-wait-meta muted exam-small" data-exam-wait="meta"></div>
        <h2 class="exam-section-title">Before you start</h2>
        <ul class="exam-rules">${studentRules(exam.settings).map((rule) => html`<li>${rule}</li>`)}</ul>
        ${exam.settings?.fullscreenRequired ? html`<p class="exam-warning-text">When the exam opens you will be asked to enter fullscreen. Close other tabs and notifications now.</p>` : ''}
      </div>
    </section>`;
};

/**
 * @param {import('../../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 * @param {{exam: object, onChange: () => void}} options  onChange: the exam started/ended or I was removed
 */
export function mountWaiting(app, host, signal, { exam, onChange }) {
  const room = new WaitingRoom({ exam, access: app.access });
  render(host, waitingMarkup(exam));
  const stateSlot = host.querySelector('[data-exam-wait="state"]');
  const metaSlot = host.querySelector('[data-exam-wait="meta"]');
  const paint = () => {
    const { state, meta } = room.view();
    stateSlot.innerHTML = countdownMarkup(state);
    metaSlot.textContent = meta;
  };

  const poller = createPoller(async () => {
    const next = await room.poll({ isAborted: () => signal.aborted });
    if (next === 'leave') onChange();
    else if (next === 'stay') paint();
  }, { delay: () => room.pollDelay(), whileHidden: true });
  const tick = setInterval(paint, 1000);
  paint();
  poller.start();
  return () => {
    clearInterval(tick);
    poller.stop();
  };
}
