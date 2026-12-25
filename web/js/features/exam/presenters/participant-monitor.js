/**
 * The Monitor tab (presenter): the participants with their progress and
 * flags, filtered by state on the server and searched locally, plus the
 * mentor's actions on one participant. State lives in an observable Store
 * ({filter, q, items, total, nextCursor, error}); each action is a Command in
 * PARTICIPANT_ACTIONS. DOM-free: the exams client and the `ui` port are injected.
 */
import { Store } from '../../../core/store.js';
import { phaseOf } from '../model/exam-phase.js';
import { compareRoll } from '../model/leaderboard.js';

export const MONITOR_FILTERS = Object.freeze([['', 'All'], ['active', 'Active'], ['finished', 'Finished'], ['removed', 'Removed']]);
const PAGE = 1000;

/**
 * Actions on one participant (Command pattern): run(exams, roomId, p, choice) and the message on success.
 * `remove` takes the mentor's choice ({keepScore}).
 */
export const PARTICIPANT_ACTIONS = Object.freeze({
  remove: { run: (exams, roomId, p, choice) => exams.removeParticipant(roomId, p.studentId, choice), done: (p) => `${p.name} was removed.` },
  reinstate: { run: (exams, roomId, p) => exams.reinstate(roomId, p.studentId), done: (p) => `${p.name} can continue.` },
  finish: { run: (exams, roomId, p) => exams.finish(roomId, p.studentId), done: (p) => `${p.name}'s attempt is finished.` },
});

/** Participants matching a search (name, roll number, branch), by roll number. */
export function visibleParticipants(items, q) {
  const needle = q.toLowerCase();
  const matches = needle ? items.filter((p) => `${p.name} ${p.rollNo} ${p.branch}`.toLowerCase().includes(needle)) : items;
  return [...matches].sort(compareRoll);
}

export class ParticipantMonitor {
  #exams;
  #roomId;
  #getExam;
  #ui;

  /**
   * @param {{exams: import('../../../api/exams.js').ExamsApi, getExam: () => object, ui: {toast: Function, toastError: Function}}} deps
   */
  constructor({ exams, getExam, ui }) {
    this.#exams = exams;
    this.#getExam = getExam;
    this.#roomId = getExam().roomId;
    this.#ui = ui;
    this.state = new Store({ filter: '', q: '', items: [], total: 0, nextCursor: null, error: '', loaded: 0 });
  }

  get live() { return this.#getExam().status === 'live'; }
  get visible() { return visibleParticipants(this.state.get('items'), this.state.get('q')); }

  pollDelay() {
    return phaseOf(this.#getExam().status).monitorPollMs;
  }

  find(id) {
    return this.state.get('items').find((p) => p.studentId === id);
  }

  /** Server-side state filter; the caller polls again. */
  setFilter(filter) { this.state.set({ filter }); }
  setSearch(q) { this.state.set({ q }); }

  /** Load the first page (polled). `loaded` changes on every completed load so the view repaints. */
  async load(signal) {
    const { filter } = this.state.state;
    try {
      const page = await this.#exams.participants(this.#roomId, { limit: PAGE, state: filter || undefined });
      if (signal?.aborted) return;
      this.state.set({ items: page.items ?? [], total: page.total ?? 0, nextCursor: page.nextCursor ?? null, error: '', loaded: this.state.get('loaded') + 1 });
    } catch (error) {
      if (error?.name === 'AbortError') return;
      this.state.set({ error: error?.message || 'Could not load participants.', loaded: this.state.get('loaded') + 1 });
    }
  }

  /** Append the next page. */
  async loadMore() {
    const { filter, nextCursor, items } = this.state.state;
    try {
      const page = await this.#exams.participants(this.#roomId, { limit: PAGE, cursor: nextCursor, state: filter || undefined });
      this.state.set({ items: [...items, ...(page.items ?? [])], nextCursor: page.nextCursor ?? null, loaded: this.state.get('loaded') + 1 });
    } catch (error) {
      this.#ui.toastError(error);
    }
  }

  /**
   * Run a participant action; resolves true when it worked (poll again).
   * @param {'remove'|'reinstate'|'finish'} name
   * @param {object} participant
   * @param {object} [choice]  for remove: {keepScore}
   */
  async act(name, participant, choice) {
    const action = PARTICIPANT_ACTIONS[name];
    try {
      await action.run(this.#exams, this.#roomId, participant, choice);
      this.#ui.toast(action.done(participant), { kind: 'success' });
      return true;
    } catch (error) {
      this.#ui.toastError(error);
      return false;
    }
  }

  /** A participant's submissions (for the answers viewer). */
  async submissions(participant) {
    return (await this.#exams.submissions(this.#roomId, participant.studentId)).items ?? [];
  }
}
