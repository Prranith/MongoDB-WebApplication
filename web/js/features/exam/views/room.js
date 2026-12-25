/**
 * /exams/:roomId — one URL for everyone. After sign-in the role-shaped exam
 * view decides the screen: the mentor's console, the student's join form,
 * waiting room, paper or outcome (the room's state, see studentStage in
 * model/exam-phase.js, mapped to screens by STAGES). Each later step re-reads
 * the exam and decides again, so a reload always lands on the right screen.
 */
import { html, on, render } from '../../../core/dom.js';
import { formatRoomId, isValidRoomId, normalizeRoomId } from '../../../contracts/room-ids.js';
import { remembersAttempt, studentStage } from '../model/exam-phase.js';
import { gateUser } from '../services/session-gate.js';
import { mountMentorConsole } from './mentor/console.js';
import { loading, notice } from './shared/ui.js';
import { mountStage } from './stage.js';
import { mountJoin } from './student/join.js';
import { mountOutcome } from './student/outcome.js';
import { mountPaper } from './student/paper.js';
import { mountWaiting } from './student/waiting.js';

function failure(host, error, roomId, retry) {
  const missing = error?.status === 404;
  render(host, html`<section class="exam-page">${notice(
    missing ? 'Exam not found' : 'Could not open the exam',
    missing ? `No exam has the room number ${formatRoomId(roomId)}. It may have been deleted, or the number is mistyped.` : error?.message || 'Check your connection and try again.',
    html`${missing ? '' : html`<button type="button" class="btn btn-primary" data-exam-room="retry">Try again</button>`}<a class="btn btn-secondary" href="/exams">Exam portal</a>`,
  )}</section>`);
  return on(host, 'click', '[data-exam-room="retry"]', retry);
}

/**
 * The screen of each student stage (model/exam-phase.js studentStage): its
 * layout and mount. `next` re-reads the exam and moves to the next stage.
 */
const STAGES = Object.freeze({
  join: { layout: 'app', mount: (app, host, s, exam, next) => mountJoin(app, host, s, { roomId: exam.roomId, exam, onJoined: next }) },
  outcome: { layout: 'app', mount: (app, host, s, exam) => mountOutcome(app, host, s, { exam }) },
  waiting: { layout: 'app', mount: (app, host, s, exam, next) => mountWaiting(app, host, s, { exam, onChange: next }) },
  paper: { layout: 'bare', mount: (app, host, s, exam, next) => mountPaper(app, host, s, { exam, onDone: next }) },
});

/**
 * Show the screen for the exam's current state (a new mount when the layout changes).
 * @param {import('../app.js').ExamApp} app
 * @param {object} exam  GET /exams/:roomId
 * @param {AbortSignal} signal  of the screen asking; nothing happens once it is gone
 */
function showStudentStage(app, exam, signal) {
  if (signal.aborted) return undefined;
  const stage = studentStage(exam);
  if (remembersAttempt(stage)) app.rooms.remember(app.user()?.id, { roomId: exam.roomId, role: 'participant', title: exam.title });
  const { layout, mount } = STAGES[stage];
  return mountStage(app.ctx, { layout, name: `exam-${stage}` },
    (host, s) => mount(app, host, s, exam, () => refetch(app, exam.roomId, s)));
}

/** Re-read the exam and show the right screen. */
async function refetch(app, roomId, signal) {
  if (signal.aborted) return;
  try {
    const exam = await app.access.open(roomId);
    if (exam.role === 'mentor') return app.navigate(`/exams/${roomId}`, { replace: true });
    showStudentStage(app, exam, signal);
  } catch (error) {
    if (signal.aborted) return;
    mountStage(app.ctx, { name: 'exam-error' }, (host, s) => failure(host, error, roomId, () => refetch(app, roomId, s)));
  }
}

/**
 * Mount the room page.
 * @param {import('../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 * @param {{roomId: string, query: object}} route
 */
export function mountRoom(app, host, signal, { roomId: rawId, query }) {
  if (!isValidRoomId(rawId)) {
    render(host, html`<section class="exam-page">${notice('Invalid room number', 'Exam room numbers have 11 digits, like 123 4567 8901.', html`<a class="btn btn-primary" href="/exams">Exam portal</a>`)}</section>`);
    return undefined;
  }
  const roomId = normalizeRoomId(rawId);
  if (roomId !== rawId) {
    queueMicrotask(() => app.navigate(`/exams/${roomId}${location.search}`, { replace: true }));
    return undefined;
  }
  let inner = null;
  const open = () => {
    inner?.();
    inner = null;
    render(host, html`<section class="exam-page">${loading('Opening the exam…')}</section>`);
    app.access.open(roomId).then((exam) => {
      if (signal.aborted) return;
      if (exam.role === 'mentor') {
        inner = mountMentorConsole(app, host, signal, exam, { tab: query?.tab, student: query?.student });
        return;
      }
      showStudentStage(app, exam, signal);
    }).catch((error) => {
      if (!signal.aborted) inner = failure(host, error, roomId, open);
    });
  };
  const stopGate = gateUser(app.ctx, host, {
    reason: 'Sign in to open this exam.', title: 'Sign in to join the exam',
    proceed: () => { open(); return () => inner?.(); },
  });
  return () => stopGate();
}
