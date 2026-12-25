/** Client for exam proctoring (/api/v1/proctoring). */
const base = (examId) => `/api/v1/proctoring/exams/${encodeURIComponent(examId)}/participants`;

export class ProctoringApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * Report a violation by the signed-in participant.
   * @param {'fullscreen_exit'|'copy_paste'} type
   * @returns {Promise<{counted, fullscreenExits, copyPasteAttempts, lastFlaggedAt, blocked, blockedReason, limits}>}
   */
  report(examId, studentId, type) {
    return this.#http.post(`${base(examId)}/${encodeURIComponent(studentId)}/violations`, { type });
  }

  /** Mentor view of every participant's counts. */
  list(examId, { limit, cursor } = {}) {
    return this.#http.get(base(examId), { query: { limit, cursor } });
  }
}
