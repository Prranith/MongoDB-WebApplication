/**
 * Exam phases (State pattern). An exam is waiting, live or ended, and what
 * the screens do depends on that phase: the console's first tab, how often it
 * polls, whether the paper may still change, the message on entering it. Each
 * phase is one object, so screens ask the phase instead of comparing status
 * strings. A student's screen (join, waiting room, paper, outcome) is a state
 * of the room derived from the exam view, chosen in one place too. DOM-free.
 */

/**
 * @typedef {object} ExamPhase
 * @property {'waiting'|'live'|'ended'} id
 * @property {'paper'|'monitor'|'results'} defaultTab    the console tab opened first
 * @property {boolean} readOnly                          the paper can no longer change
 * @property {number} consolePollMs
 * @property {number} monitorPollMs
 * @property {number} resultsPollMs                      results tab and leaderboard page
 * @property {string} enterMessage                       told to the mentor when the exam moves into this phase
 */

/** @type {Readonly<Record<string, ExamPhase>>} */
export const EXAM_PHASES = Object.freeze({
  waiting: Object.freeze({
    id: 'waiting', defaultTab: 'paper', readOnly: false,
    consolePollMs: 4000, monitorPollMs: 15_000, resultsPollMs: 60_000, enterMessage: '',
  }),
  live: Object.freeze({
    id: 'live', defaultTab: 'monitor', readOnly: false,
    consolePollMs: 4000, monitorPollMs: 5000, resultsPollMs: 10_000, enterMessage: 'The exam is live.',
  }),
  ended: Object.freeze({
    id: 'ended', defaultTab: 'results', readOnly: true,
    consolePollMs: 30_000, monitorPollMs: 15_000, resultsPollMs: 60_000, enterMessage: 'The exam has ended.',
  }),
});

/** Any other status: the Results tab first, nothing locked, the slow polls. */
const UNKNOWN = Object.freeze({
  defaultTab: 'results', readOnly: false, consolePollMs: 4000, monitorPollMs: 15_000, resultsPollMs: 60_000, enterMessage: '',
});

/** The phase of a status; the only place that maps status strings to behaviour. */
export function phaseOf(status) {
  return EXAM_PHASES[status] ?? Object.freeze({ ...UNKNOWN, id: status });
}

/** True when the participant's attempt can no longer go on (from GET /exams/:id or /status). */
export function attemptOver(view) {
  return view.status !== 'live' || !view.me || Boolean(view.me.removed) || Boolean(view.me.finished);
}

/**
 * The student's screen for a role-shaped exam view (the room's state).
 * @returns {'join'|'outcome'|'waiting'|'paper'}
 */
export function studentStage(exam) {
  const me = exam.me;
  if (exam.role === 'guest' || !me) return 'join';
  if (me.removed || me.finished || exam.status === 'ended') return 'outcome';
  return exam.status === 'waiting' ? 'waiting' : 'paper';
}

/** Only an attempt still in progress is remembered as "the exam you are taking". */
export const remembersAttempt = (stage) => stage === 'waiting' || stage === 'paper';
