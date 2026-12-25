/**
 * The mentor's e-mail actions: which delivery record a request lands in and
 * what to tell the mentor afterwards. DOM-free; mirrors the notification
 * service (a details request for a waiting exam with a start time is the
 * "scheduled" email, for a started one the "started" email).
 */

/** Delivery-record kind a "details" request is recorded under. */
export function detailsKind(exam) {
  if (exam?.status && exam.status !== 'waiting') return 'started';
  return exam?.schedule?.startAt ? 'scheduled' : 'details';
}

/** What may be requested now: {details, results} booleans. */
export function mailActions(exam) {
  return { details: exam?.status !== 'ended', results: exam?.status === 'ended' };
}

/**
 * The toast after a request, from the delivery status read right after it.
 * @param {object|null} status  GET /notifications/exams/:id
 * @param {string} recordKind   detailsKind(exam) or 'results'
 * @param {string} requestedAt  ISO time from the request's response
 * @returns {{tone: 'success'|'error'|'info', message: string}}
 */
export function requestOutcome(status, recordKind, requestedAt) {
  const record = status?.[recordKind];
  const asked = Date.parse(requestedAt ?? '');
  const sentAt = Date.parse(record?.sentAt ?? '');
  const what = recordKind === 'results' ? 'The results were' : 'The exam details were';
  if (record?.state === 'sent' && (!Number.isFinite(asked) || sentAt >= asked - 5000)) {
    return { tone: 'success', message: `${what} e-mailed to you.` };
  }
  if (record?.state === 'failed') {
    return { tone: 'error', message: `The e-mail could not be sent${record.error ? ` (${record.error})` : ''}. Try again in a few minutes.` };
  }
  return { tone: 'info', message: 'E-mail requested. It should arrive in a few minutes.' };
}
