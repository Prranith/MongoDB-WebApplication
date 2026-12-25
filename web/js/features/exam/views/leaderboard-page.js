/**
 * /exams/:roomId/leaderboard — the ranked results for the mentor and the
 * students of an exam (read through app.results), refreshing faster while
 * the exam is live (the phase's resultsPollMs).
 */
import { html, render } from '../../../core/dom.js';
import { formatRoomId, isValidRoomId, normalizeRoomId } from '../../../contracts/room-ids.js';
import { phaseOf } from '../model/exam-phase.js';
import { createPoller } from '../services/poller.js';
import { gateUser } from '../services/session-gate.js';
import { mountLeaderboard } from './shared/leaderboard-table.js';
import { openSubmissions } from './shared/submission-viewer.js';
import { loading, notice, statusChip } from './shared/ui.js';

function showBoard(app, host, signal, exam) {
  const mentor = exam.role === 'mentor';
  render(host, html`
    <section class="exam-page exam-wide">
      <header class="exam-lb-head">
        <a class="exam-back" href="/exams/${exam.roomId}">← ${mentor ? 'Exam console' : 'Exam'}</a>
        <h1 class="exam-page-title">${exam.title} · Leaderboard</h1>
        <div class="muted"><span class="mono">${exam.displayRoomId || formatRoomId(exam.roomId)}</span> ${statusChip(exam.status)}
          <span data-exam-lbp="meta"></span></div>
      </header>
      <div class="card exam-card" data-exam-lbp="table"></div>
    </section>`);
  const meta = host.querySelector('[data-exam-lbp="meta"]');
  const table = mountLeaderboard(host.querySelector('[data-exam-lbp="table"]'), {
    mentor,
    source: app.results.source(exam.roomId, {
      onPage: (page) => {
        meta.textContent = `· ${page.total} participant(s) · ${page.questionCount ?? exam.questionCount ?? 0} questions · ${page.maxScore ?? 0} marks`;
      },
    }),
    onView: mentor ? (row) => openSubmissions({
      row, questions: exam.questions ?? [], load: () => app.results.submissions(exam.roomId, row.studentId),
    }) : null,
  });
  let status = exam.status;
  const poller = createPoller(async () => {
    const next = await app.access.status(exam.roomId);
    if (signal.aborted) return;
    status = next.status;
    await table.refresh();
  }, { delay: () => phaseOf(status).resultsPollMs });
  const startTimer = setTimeout(() => poller.start(), 10_000);
  return () => {
    clearTimeout(startTimer);
    poller.stop();
    table.destroy();
  };
}

/**
 * @param {import('../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 * @param {{roomId: string}} route
 */
export function mountLeaderboardPage(app, host, signal, { roomId: rawId }) {
  if (!isValidRoomId(rawId)) {
    render(host, html`<section class="exam-page">${notice('Invalid room number', '', html`<a class="btn btn-primary" href="/exams">Exam portal</a>`)}</section>`);
    return undefined;
  }
  const roomId = normalizeRoomId(rawId);
  let inner = null;
  const stopGate = gateUser(app.ctx, host, {
    reason: 'Sign in to see the leaderboard.',
    proceed: () => {
      render(host, html`<section class="exam-page">${loading()}</section>`);
      app.access.open(roomId).then((exam) => {
        if (signal.aborted) return;
        if (exam.role === 'guest') {
          render(host, html`<section class="exam-page">${notice('Join the exam first', 'Only the mentor and the students of this exam can see its leaderboard.', html`<a class="btn btn-primary" href="/exams/${roomId}">Join exam</a>`)}</section>`);
          return;
        }
        inner = showBoard(app, host, signal, exam);
      }).catch((error) => {
        if (signal.aborted) return;
        render(host, html`<section class="exam-page">${notice(error?.status === 404 ? 'Exam not found' : 'Could not load the leaderboard', error?.message ?? '', html`<a class="btn btn-secondary" href="/exams">Exam portal</a>`)}</section>`);
      });
      return () => inner?.();
    },
  });
  return () => stopGate();
}
