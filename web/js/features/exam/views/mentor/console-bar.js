/**
 * The console's top bar: title, room number and invite link, state chips
 * (status, schedule, lock, participants, timer) and the lifecycle buttons.
 */
import { html } from '../../../../core/dom.js';
import { formatRoomId, inviteUrl } from '../../../../contracts/room-ids.js';
import { formatClock, formatCountdown, formatWhen, timeTone } from '../../model/time.js';
import { scheduleChip, startAction } from '../../model/schedule.js';
import { statusChip } from '../shared/ui.js';

/** Text of the ticking parts (timer, schedule countdown). */
export function tickTexts(exam, { now, secondsLeft }) {
  const chip = scheduleChip({ status: exam.status, schedule: exam.schedule, now, formatWhen, formatCountdown });
  const timer = exam.status === 'live' && exam.settings?.timed && secondsLeft !== null ? formatClock(secondsLeft) : '';
  return { schedule: chip, timer, tone: timeTone(secondsLeft) };
}

function primaryButton(exam, now) {
  const action = startAction({ status: exam.status, schedule: exam.schedule, now });
  if (exam.status === 'live') return html`<button type="button" class="btn btn-primary btn-danger" data-exam-con="end">End exam</button>`;
  if (!action) return '';
  const tone = action.tone === 'secondary' ? 'btn-secondary' : 'btn-primary';
  return html`<button type="button" class="btn ${tone}" data-exam-con="${action.action}" title="${action.title}" ${action.disabled ? 'disabled' : ''}>${action.label}</button>`;
}

/**
 * The bar.
 * @param {object} exam  mentor view
 * @param {{now: number, secondsLeft: number|null, hasMail: boolean, menuOpen: boolean}} options
 */
export function consoleBar(exam, { now, secondsLeft, hasMail, menuOpen }) {
  const tick = tickTexts(exam, { now, secondsLeft });
  const waiting = exam.status === 'waiting';
  return html`
    <header class="exam-console-bar">
      <div class="exam-console-id">
        <a class="exam-back" href="/exams">← Exams</a>
        <h1 class="exam-console-title">${exam.title}</h1>
        <div class="exam-console-room">
          <button type="button" class="exam-room-copy" data-exam-con="copy-room" title="Copy the room number">
            <span class="exam-room-number mono">${exam.displayRoomId || formatRoomId(exam.roomId)}</span></button>
          <button type="button" class="btn btn-ghost btn-sm" data-exam-con="copy-link" title="${inviteUrl(exam.roomId)}">Copy invite link</button>
        </div>
      </div>
      <div class="exam-console-state">
        ${statusChip(exam.status)}
        ${tick.schedule ? html`<button type="button" class="exam-chip exam-chip-${tick.schedule.ready ? 'scheduled' : 'unconfirmed'}" data-exam-con="schedule" data-exam-tick="schedule" title="${tick.schedule.title}">${tick.schedule.text}</button>` : ''}
        ${exam.locked && exam.status !== 'ended' ? html`<span class="exam-chip exam-chip-locked">Joining locked</span>` : ''}
        <span class="exam-chip exam-chip-count">${exam.participantCount ?? 0} joined</span>
        ${tick.timer ? html`<span class="exam-timer exam-timer-${tick.tone} mono" data-exam-tick="timer" aria-label="Time left">${tick.timer}</span>` : ''}
        ${exam.status === 'ended' ? html`<span class="muted exam-small">Ended ${formatWhen(exam.endedAt)}${exam.endReason ? ` · ${exam.endReason}` : ''}</span>` : ''}
      </div>
      <div class="exam-console-actions">
        ${exam.status !== 'ended' ? html`<button type="button" class="btn btn-secondary btn-sm" data-exam-con="lock">${exam.locked ? 'Unlock joining' : 'Lock joining'}</button>` : ''}
        ${primaryButton(exam, now)}
        <div class="exam-menu-wrap">
          <button type="button" class="btn btn-ghost btn-sm" data-exam-con="menu" aria-haspopup="true" aria-expanded="${menuOpen}">More ▾</button>
          <div class="exam-menu" role="menu" ${menuOpen ? '' : 'hidden'}>
            ${exam.status !== 'ended' ? html`<button type="button" role="menuitem" data-exam-con="settings">Rules…</button>` : ''}
            ${waiting ? html`<button type="button" role="menuitem" data-exam-con="schedule">Start time…</button>` : ''}
            ${hasMail ? html`<button type="button" role="menuitem" data-exam-con="mail">E-mails…</button>` : ''}
            <a role="menuitem" href="/exams/${exam.roomId}/leaderboard">Leaderboard page</a>
            <button type="button" role="menuitem" class="exam-danger-text" data-exam-con="delete">Delete exam…</button>
          </div>
        </div>
      </div>
    </header>`;
}
