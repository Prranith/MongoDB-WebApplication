/**
 * The mentor's configuration of an exam outside the paper: its rules
 * (settings) and its start time. DOM-free; dialogs call this through ExamApp.
 */
export class ExamConfiguration {
  #exams;

  /** @param {{exams: import('../../../api/exams.js').ExamsApi}} deps */
  constructor({ exams }) {
    this.#exams = exams;
  }

  /** Save a settings patch; resolves the exam's settings after the change. */
  async saveRules(roomId, patch) {
    return (await this.#exams.updateSettings(roomId, patch)).settings;
  }

  /** Set, move or clear (null) the start time. A changed time always needs confirming again. */
  setStartTime(roomId, startAt) {
    return this.#exams.setSchedule(roomId, { startAt, confirmed: false });
  }
}
