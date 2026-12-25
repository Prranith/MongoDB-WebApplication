/**
 * Exam e-mails on request: the exam service publishes the request and the
 * notification service sends it, so the outcome is read back from the
 * delivery status. DOM-free; the mail dialog renders what this returns.
 */
import { detailsKind, requestOutcome } from '../model/mail.js';

export class ExamMail {
  #exams;
  #notifications;

  /**
   * @param {{exams: {requestEmail: Function}, notifications: import('./notification-status.js').NotificationStatus}} deps
   */
  constructor({ exams, notifications }) {
    this.#exams = exams;
    this.#notifications = notifications;
  }

  get available() {
    return this.#notifications.available;
  }

  /** Delivery state of each exam e-mail. */
  status(roomId) {
    return this.#notifications.examStatus(roomId);
  }

  /**
   * Ask for an e-mail, then read the delivery state to tell the mentor what happened.
   * @param {object} exam
   * @param {'details'|'results'} kind
   * @param {{readStatus?: () => Promise<object|null>}} [options]  readStatus: reload (and show) the status; null when unreadable
   * @returns {Promise<{tone: string, message: string}>}  rejects when the request itself fails
   */
  async request(exam, kind, { readStatus = () => this.status(exam.roomId).catch(() => null) } = {}) {
    const request = await this.#exams.requestEmail(exam.roomId, kind);
    const status = await readStatus();
    return requestOutcome(status, kind === 'results' ? 'results' : detailsKind(exam), request.requestedAt);
  }
}
