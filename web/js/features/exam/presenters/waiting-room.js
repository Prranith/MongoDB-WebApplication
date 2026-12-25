/**
 * WaitingRoom presenter: the waiting screen's state and rules, DOM-free.
 * Keeps the server-synced clock, the schedule and the participant count from
 * the status polls, decides what the countdown shows and how often to poll,
 * and says when the student must leave the waiting room (the exam started or
 * ended, or the student was removed or finished).
 */
import { studentPollDelay, waitState } from '../model/schedule.js';
import { formatWhen, ServerClock } from '../model/time.js';

export class WaitingRoom {
  #roomId;
  #access;
  #clock;
  #schedule;
  #participants;
  #startingSince = null;

  /**
   * @param {{exam: object, access: {status: (roomId: string) => Promise<object>}, clock?: ServerClock}} deps
   *   exam: GET /exams/:roomId for a waiting participant
   */
  constructor({ exam, access, clock = new ServerClock() }) {
    this.#roomId = exam.roomId;
    this.#access = access;
    this.#clock = clock;
    this.#clock.sync(exam.serverTime);
    this.#schedule = exam.schedule;
    this.#participants = exam.participantCount ?? 0;
  }

  /** What to show now: the wait state (countdown or message) and the meta line. */
  view() {
    const now = this.#clock.now();
    const state = waitState({ schedule: this.#schedule, now, startingSince: this.#startingSince });
    if (state.kind === 'starting' && this.#startingSince === null) this.#startingSince = now;
    const starts = this.#schedule?.startAt && this.#schedule.confirmed ? ` · starts ${formatWhen(this.#schedule.startAt)}` : '';
    return { state, meta: `${this.#participants} student(s) joined${starts}` };
  }

  /**
   * One status poll.
   * @param {{isAborted?: () => boolean}} [options]
   * @returns {Promise<'stay'|'leave'|'gone'>} gone: the screen went away meanwhile
   */
  async poll({ isAborted = () => false } = {}) {
    const status = await this.#access.status(this.#roomId);
    if (isAborted()) return 'gone';
    this.#clock.sync(status.serverTime);
    this.#schedule = status.schedule;
    this.#participants = status.participantCount ?? this.#participants;
    return status.status !== 'waiting' || status.me?.removed || status.me?.finished ? 'leave' : 'stay';
  }

  /** Poll every second in the last five seconds before a confirmed start, else by class size. */
  pollDelay() {
    const remaining = this.#schedule?.confirmed ? this.#clock.until(this.#schedule.startAt) : NaN;
    if (Number.isFinite(remaining) && remaining < 5000) return 1000;
    return studentPollDelay(this.#participants);
  }
}
