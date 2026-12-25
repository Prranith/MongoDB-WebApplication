/**
 * Lifecycle calls on an exam as a whole (start, confirm the schedule, end,
 * lock, delete, warm-up) and the rules around them. DOM-free: the mentor
 * commands (presenters/mentor-commands.js) ask for confirmation and report
 * the outcome; this object only talks to the server and the room memory.
 */
export class ExamLifecycle {
  #exams;
  #rooms;
  #user;
  #now;

  /**
   * @param {{exams: import('../../../api/exams.js').ExamsApi, rooms: import('./active-exams.js').ActiveExams,
   *          user: () => object|null, now?: () => number}} deps
   */
  constructor({ exams, rooms, user, now = () => Date.now() }) {
    this.#exams = exams;
    this.#rooms = rooms;
    this.#user = user;
    this.#now = now;
  }

  /** True while a start time is set and still ahead. */
  schedulePending(exam) {
    return Boolean(exam.schedule?.startAt) && Date.parse(exam.schedule.startAt) > this.#now();
  }

  /** Deleting a started exam needs force (it purges answers and results too). */
  needsForce(exam) {
    return exam.status !== 'waiting';
  }

  /** Warm the code runtimes the paper uses, so the first runs are fast. Fire and forget. */
  warmUp(exam, questions) {
    if (!questions.some((q) => q.type === 'coding')) return;
    this.#exams.warmup(exam.roomId).catch(() => {});
  }

  /** Start now, cancelling a pending schedule. @returns {Promise<{alreadyLive: boolean}>} */
  start(exam, questions) {
    this.warmUp(exam, questions);
    return this.#exams.start(exam.roomId, { overrideSchedule: Boolean(exam.schedule) });
  }

  /** Confirm the schedule so the exam opens by itself. */
  async confirmSchedule(exam, questions) {
    await this.#exams.setSchedule(exam.roomId, { startAt: exam.schedule.startAt, confirmed: true });
    this.warmUp(exam, questions);
  }

  /** @returns {Promise<{alreadyEnded: boolean}>} */
  end(exam) {
    return this.#exams.end(exam.roomId);
  }

  /** Lock or unlock joining, the opposite of the current state. */
  toggleLock(exam) {
    return exam.locked ? this.#exams.unlock(exam.roomId) : this.#exams.lock(exam.roomId);
  }

  /** Delete the exam and forget the room on this device. */
  async remove(exam) {
    await this.#exams.remove(exam.roomId, { force: this.needsForce(exam) });
    this.#rooms.forget(this.#user()?.id, exam.roomId, { everywhere: true });
  }
}
