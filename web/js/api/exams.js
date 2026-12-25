/**
 * Client for proctored exams (/api/v1/exams). Sign-in required except where noted.
 *
 * Work calls (submissions, runs, queries, test-case outputs) may queue: the HttpClient
 * follows a 202 {job} to the final result. Pass onProgress to receive NDJSON progress.
 *
 * Paper shape (PUT questions), each question:
 *   {id?, type: 'mcq'|'coding'|'mongo_query'|'sql_query', title, text, marks, mediaIds,
 *    mcq?: {options, correctOptions, multiSelect, partialCredit},
 *    coding?: {allowedLanguages, templateType, templates: {lang: {starterCode, driverCode, editorialCode}},
 *              testCases: [{input, expectedOutput, isSample}]},
 *    query?: {datasetIds, expectedQuery, orderSensitive}}
 *
 * Times sent to the server carry the browser's zone (offset east of UTC and a label) so
 * emails show the mentor's local time; callers may pass their own.
 */
import { withZone } from '../core/time-zone.js';

export class ExamsApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  #path(roomId, suffix = '') {
    return `/api/v1/exams/${encodeURIComponent(roomId)}${suffix}`;
  }

  // ---- lifecycle (mentor) ---------------------------------------------------

  /** @param {{title, settings?, roomId?, reservationToken?, schedule?}} request */
  create(request) {
    return this.#http.post('/api/v1/exams', request);
  }

  /**
   * The signed-in mentor's own exams, newest first ("Your exams").
   * @param {{status?: string, limit?: number, cursor?: string}} [options]  status: waiting|live|ended|active, comma-separated
   * @param {{signal?: AbortSignal}} [request]
   * @returns {Promise<{items: object[], nextCursor: string|null, total: number}>}
   */
  mine({ status, limit, cursor } = {}, { signal } = {}) {
    return this.#http.get('/api/v1/exams', { query: { mine: true, status: status || undefined, limit, cursor }, signal });
  }

  /** Role-shaped view: the mentor sees the paper; a participant only while live. */
  get(roomId) {
    return this.#http.get(this.#path(roomId));
  }

  /** Cheap poll for state, timer and counts. */
  status(roomId) {
    return this.#http.get(this.#path(roomId, '/status'));
  }

  /**
   * Partial settings: {timed, durationMinutes, fullscreenRequired, blockCopyPaste, maxFullscreenExits,
   * maxCopyPasteAttempts, revealHiddenFailures}. Once live only the limits and reveals may change (422).
   */
  updateSettings(roomId, settings) {
    return this.#http.patch(this.#path(roomId, '/settings'), settings);
  }

  /**
   * Set, move or clear (startAt null) the automatic start. Only a confirmed schedule auto-starts.
   * @param {{startAt: number|string|null, confirmed?: boolean, tzOffsetMinutes?: number, tzLabel?: string}} schedule
   * @returns {Promise<{roomId, schedule: {startAt, confirmed, tzOffsetMinutes, tzLabel}|null}>}
   */
  setSchedule(roomId, schedule) {
    const at = schedule.startAt ? new Date(schedule.startAt) : new Date();
    return this.#http.put(this.#path(roomId, '/schedule'), withZone(schedule, at));
  }

  /**
   * Start now. A pending schedule needs overrideSchedule (409 EXAM_SCHEDULED otherwise).
   * @returns {Promise<{roomId, status, locked, startedAt, endedAt, endReason, alreadyLive}>}
   */
  start(roomId, { overrideSchedule = false, tzOffsetMinutes, tzLabel } = {}) {
    return this.#http.post(this.#path(roomId, '/start'), withZone({ overrideSchedule, tzOffsetMinutes, tzLabel }));
  }

  end(roomId) {
    return this.#http.post(this.#path(roomId, '/end'));
  }

  lock(roomId) {
    return this.#http.post(this.#path(roomId, '/lock'));
  }

  unlock(roomId) {
    return this.#http.post(this.#path(roomId, '/unlock'));
  }

  /** Without force only a waiting exam can be deleted. */
  remove(roomId, { force = false } = {}) {
    return this.#http.delete(this.#path(roomId), { query: { force: force || undefined } });
  }

  /**
   * Ask for an exam email now: 'details' (any time) or 'results' (once ended; 409 EXAM_NOT_ENDED before).
   * The notification service sends it; read the outcome from notifications.examStatus().
   * @returns {Promise<{roomId, kind, requestId, requestedAt}>}  202
   */
  requestEmail(roomId, kind = 'details') {
    return this.#http.post(this.#path(roomId, '/emails'), withZone({ kind }));
  }

  /** Warm the runtimes the paper needs: {languages, ready}. */
  warmup(roomId) {
    return this.#http.post(this.#path(roomId, '/warmup'));
  }

  // ---- paper (mentor) -------------------------------------------------------

  /** Replace the paper: {paperVersion, questionCount, changedQuestionIds, removedQuestionIds, schedule, questions}. */
  saveQuestions(roomId, questions) {
    return this.#http.put(this.#path(roomId, '/questions'), { questions });
  }

  /** @param {{name: string, documents: object[]}} dataset */
  addDataset(roomId, dataset) {
    return this.#http.post(this.#path(roomId, '/datasets'), dataset);
  }

  removeDataset(roomId, datasetId) {
    return this.#http.delete(this.#path(roomId, `/datasets/${encodeURIComponent(datasetId)}`));
  }

  datasetSchema(roomId, datasetId) {
    return this.#http.get(this.#path(roomId, `/datasets/${encodeURIComponent(datasetId)}/schema`));
  }

  /** Freeze the expected result of a query question now. */
  freezeAnswerKey(roomId, questionId) {
    return this.#http.put(this.#path(roomId, `/questions/${encodeURIComponent(questionId)}/answer-key`));
  }

  previewAnswerKey(roomId, questionId) {
    return this.#http.get(this.#path(roomId, `/questions/${encodeURIComponent(questionId)}/answer-key`));
  }

  /**
   * Run the editorial solution over inputs to fill expected outputs: {outputs, allOk}.
   * @param {{language, editorialCode, templateType?, driverCode?, inputs: string[]}} request
   */
  testCaseOutputs(roomId, request, { onProgress } = {}) {
    return this.#http.post(this.#path(roomId, '/test-case-outputs'), request, { stream: Boolean(onProgress), onProgress });
  }

  // ---- participants ---------------------------------------------------------

  /** Student joins (201) or rejoins (200). @param {{name, rollNo, branch, section?}} profile */
  join(roomId, profile) {
    return this.#http.post(this.#path(roomId, '/participants'), profile);
  }

  /** Mentor: cursor pages with violations. Student: the public list. */
  participants(roomId, { limit, cursor, state } = {}) {
    return this.#http.get(this.#path(roomId, '/participants'), { query: { limit, cursor, state } });
  }

  removeParticipant(roomId, studentId, { keepScore = false } = {}) {
    return this.#http.delete(this.#path(roomId, `/participants/${encodeURIComponent(studentId)}`),
      { query: { keepScore: keepScore || undefined } });
  }

  reinstate(roomId, studentId) {
    return this.#http.post(this.#path(roomId, `/participants/${encodeURIComponent(studentId)}/reinstate`));
  }

  /** A student finishes their own attempt (or the mentor finishes it for them). */
  finish(roomId, studentId) {
    return this.#http.post(this.#path(roomId, `/participants/${encodeURIComponent(studentId)}/finish`));
  }

  withdraw(roomId, studentId, { reason = '' } = {}) {
    return this.#http.post(this.#path(roomId, `/participants/${encodeURIComponent(studentId)}/withdraw`), { reason });
  }

  submissions(roomId, studentId) {
    return this.#http.get(this.#path(roomId, `/participants/${encodeURIComponent(studentId)}/submissions`));
  }

  // ---- work (student) -------------------------------------------------------

  /**
   * Submit, autosave or dry-run an answer. Reuse submissionKey (and idempotencyKey) when retrying.
   * @param {{questionId, answer: {selectedOptions?, code?, language?, query?}, autosave?, dryRun?, submissionKey?}} request
   */
  submit(roomId, request, { onProgress, idempotencyKey, signal } = {}) {
    return this.#http.post(this.#path(roomId, '/submissions'), request,
      { stream: Boolean(onProgress), onProgress, idempotencyKey, signal });
  }

  /** @param {{questionId, language, code, mode?: 'samples'|'custom', stdin?, stdins?}} request */
  run(roomId, request, { onProgress, signal } = {}) {
    return this.#http.post(this.#path(roomId, '/runs'), request, { stream: Boolean(onProgress), onProgress, signal });
  }

  /** @param {{query, kind?: 'mongo_query'|'sql_query', questionId?, datasetIds?, limit?}} request */
  query(roomId, request, { signal } = {}) {
    return this.#http.post(this.#path(roomId, '/queries'), request, { signal });
  }

  // ---- results --------------------------------------------------------------

  /**
   * @param {{limit?, offset?, cursor?, sort?: 'score'|'roll', q?}} [options]
   * @param {{signal?: AbortSignal}} [request]
   */
  leaderboard(roomId, options = {}, { signal } = {}) {
    return this.#http.get(this.#path(roomId, '/leaderboard'), { query: options, signal });
  }

  /** Mentor: the full archive as JSON. */
  archive(roomId) {
    return this.#http.get(this.#path(roomId, '/archive'));
  }
}
