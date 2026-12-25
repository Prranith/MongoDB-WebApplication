/**
 * The end of a student's attempt: finished, the exam ended, or removed
 * (by the mentor or by proctoring). Shows the student's own answers and
 * scores, and a link to the leaderboard.
 */
import { html, render } from '../../../../core/dom.js';
import { formatRoomId } from '../../../../contracts/room-ids.js';
import { removalInfo } from '../../model/proctoring.js';
import { formatWhen } from '../../model/time.js';
import { submissionsMarkup } from '../shared/submission-viewer.js';
import { loading, statusChip } from '../shared/ui.js';

function headline(exam) {
  const me = exam.me ?? {};
  if (me.removed) {
    const info = removalInfo(me.removed);
    return { chip: info.chip, tone: 'ended', title: info.title, message: info.message };
  }
  if (me.finished) {
    return { chip: 'SUBMITTED', tone: 'done', title: 'Your exam is submitted',
      message: `You finished${me.finishedAt ? ` at ${formatWhen(me.finishedAt)}` : ''}. Your answers are saved.` };
  }
  return { chip: 'ENDED', tone: 'ended', title: 'The exam has ended', message: 'Answers can no longer be changed. Your saved answers were graded.' };
}

/**
 * @param {import('../../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 * @param {{exam: object}} options  participant view
 */
export function mountOutcome(app, host, signal, { exam }) {
  const head = headline(exam);
  const me = exam.me ?? {};
  app.rooms.forget(app.user()?.id, exam.roomId);
  render(host, html`
    <section class="exam-page exam-narrow exam-outcome">
      <div class="card exam-card">
        <span class="exam-chip exam-chip-${head.tone} exam-outcome-chip">${head.chip}</span>
        <h1 class="exam-page-title">${head.title}</h1>
        <p class="muted">${head.message}</p>
        <div class="exam-wait-me">
          <strong>${exam.title}</strong> <span class="mono muted">${exam.displayRoomId || formatRoomId(exam.roomId)}</span> ${statusChip(exam.status)}
          <div class="muted">${me.name} · <span class="mono">${me.rollNo}</span></div>
        </div>
        <div class="exam-form-actions">
          <a class="btn btn-secondary" href="/exams/${exam.roomId}/leaderboard">Leaderboard</a>
          <a class="btn btn-ghost" href="/exams">Exam portal</a>
        </div>
      </div>
      <section class="card exam-card">
        <h2 class="exam-section-title">Your answers <span class="muted exam-small" data-exam-out="total"></span></h2>
        <div data-exam-out="answers">${loading('Loading your answers…')}</div>
      </section>
    </section>`);

  const slot = host.querySelector('[data-exam-out="answers"]');
  if (me.studentId) {
    app.results.submissions(exam.roomId, me.studentId).then((records) => {
      if (signal.aborted) return;
      const score = records.reduce((sum, r) => sum + (r.graded?.score ?? 0), 0);
      host.querySelector('[data-exam-out="total"]').textContent = records.length ? `· ${score} / ${exam.maxScore ?? '?'} marks` : '';
      slot.innerHTML = submissionsMarkup(exam.questions ?? [], records);
    }).catch((error) => {
      if (!signal.aborted) slot.innerHTML = html`<p class="muted">${error?.status === 403 ? 'Your answers are not available.' : error?.message || 'Could not load your answers.'}</p>`;
    });
  } else {
    slot.innerHTML = html`<p class="muted">No answers.</p>`;
  }
}
