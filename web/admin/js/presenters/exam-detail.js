/**
 * ExamDetailPresenter (Presenter, MVP): the data behind one exam drawer,
 * without DOM. It loads the exam with the current roster page, keeps the
 * roster's page and search, caches the paper (shared by three tabs, retried
 * after a failure), pages the exam's jobs and describes the operator
 * actions. views/exam-detail.js renders what it returns.
 */
import { CursorList } from '../paging.js';

export const ROSTER_PAGE_SIZE = 25;
const JOBS_PAGE_SIZE = 50;

/**
 * Operator actions on an exam (Registry): what to call, the confirmation and
 * the success text. `after` tells the view what to do next.
 * @type {Readonly<Record<string, {call: (api: object, roomId: string) => Promise<any>, success: string|((r: any) => string),
 *   confirm: {title: string, body: string, confirmLabel: string, danger: boolean}, after: 'reopen'|'close'}>>}
 */
export const EXAM_ACTIONS = Object.freeze({
  end: {
    call: (api, roomId) => api.endExam(roomId),
    success: (r) => (r?.alreadyEnded ? 'The exam had already ended' : 'Exam ended for everyone'),
    confirm: { title: 'End this exam now?', body: 'Every student is stopped and their answers are final.', confirmLabel: 'End exam', danger: true },
    after: 'reopen',
  },
  delete: {
    call: (api, roomId) => api.deleteExam(roomId),
    success: 'Exam deleted',
    confirm: { title: 'Permanently delete this exam?', body: 'The paper, submissions, results and media are removed. This cannot be undone.', confirmLabel: 'Delete exam', danger: true },
    after: 'close',
  },
});

export class ExamDetailPresenter {
  #api;
  #roomId;
  #options;
  #paper = null;
  /** The roster's query and the last page loaded. */
  roster = { page: 1, q: '', data: null };
  jobs;

  /**
   * @param {{api: import('../api.js').AdminApi, roomId: string, signal: AbortSignal}} deps  signal: the drawer's
   */
  constructor({ api, roomId, signal }) {
    this.#api = api;
    this.#roomId = roomId;
    this.#options = { signal };
    this.jobs = new CursorList((cursor) => api.examJobs(roomId, { cursor, limit: JOBS_PAGE_SIZE }, this.#options));
  }

  get roomId() { return this.#roomId; }

  /** The exam detail with the current roster page (also the first load). */
  async load() {
    const { page, q } = this.roster;
    this.roster.data = await this.#api.exam(this.#roomId, { page, limit: ROSTER_PAGE_SIZE, q }, this.#options);
    return this.roster.data;
  }

  /** Previous or next roster page (never before page 1); reloads. */
  turnPage(direction) {
    this.roster.page = Math.max(1, this.roster.page + (direction === 'next' ? 1 : -1));
    return this.load();
  }

  /** Search the roster from page 1; reloads. */
  search(text) {
    this.roster.q = String(text ?? '').trim();
    this.roster.page = 1;
    return this.load();
  }

  /** Roster paging numbers for the view. */
  rosterPages() {
    const { data } = this.roster;
    return { page: data.page, pages: Math.max(1, Math.ceil((data.total ?? 0) / (data.limit || ROSTER_PAGE_SIZE))) };
  }

  /** The paper (questions, datasets, audit), fetched once; a failure lets the next tab visit try again. */
  paper() {
    this.#paper ??= this.#api.examPaper(this.#roomId, this.#options).catch((error) => {
      this.#paper = null;
      throw error;
    });
    return this.#paper;
  }

  media() { return this.#api.examMedia(this.#roomId, this.#options); }

  /** The first page of the exam's jobs. */
  async loadJobs() {
    await this.jobs.load({ reset: true });
    return this.jobs;
  }

  /** @returns {Promise<boolean>} whether older jobs were appended */
  moreJobs() { return this.jobs.more(); }

  /**
   * An operator action ready for runAction(): {run, success, confirm, after}.
   * @param {'end'|'delete'} kind
   */
  action(kind) {
    const action = EXAM_ACTIONS[kind];
    if (!action) throw new Error(`Unknown exam action "${kind}"`);
    return { run: () => action.call(this.#api, this.#roomId), success: action.success, confirm: action.confirm, after: action.after };
  }
}
