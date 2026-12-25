/**
 * Creating an exam (presenter of /exams/new): the reserved room number, an
 * optional paper file to import, building the create request from the form
 * values and creating the exam. State lives in an observable Store
 * ({reservation, reserveFailed, paper, paperText}) the view repaints from.
 * DOM-free: gateways, the importer, toasts and navigation are injected.
 */
import { Store } from '../../../core/store.js';
import { browserZone } from '../../../core/time-zone.js';
import { formatRoomId } from '../../../contracts/room-ids.js';
import { readPaperFile } from '../model/paper-transfer.js';
import { lockedFieldsMessage, settingsPatch } from '../model/settings.js';

/**
 * The create request for the form values, or the first problem.
 * @param {object} values      the form's named controls (title + rules)
 * @param {{startAt?: number|null, error?: string}} schedule  read from the schedule fields
 * @param {{roomId: string, token: string}|null} reservation
 * @returns {{request?: object, error?: string}}
 */
export function createRequest(values, schedule, reservation) {
  const title = String(values.title ?? '').trim();
  if (!title) return { error: 'Give the exam a title.' };
  const { patch, error } = settingsPatch(values);
  if (error) return { error };
  if (schedule.error) return { error: schedule.error };
  const request = { title, settings: patch };
  if (reservation) Object.assign(request, { roomId: reservation.roomId, reservationToken: reservation.token });
  if (schedule.startAt) request.schedule = { startAt: schedule.startAt, confirmed: false, ...browserZone(new Date(schedule.startAt)) };
  return { request };
}

/** The line shown under "Import paper file…". */
export const paperSummary = (fileName, paper) =>
  `${fileName}: ${paper.questions.length} question(s), ${paper.datasets.length} dataset(s), ${paper.media.length} image(s)`;

export class CreateExam {
  #roomIds;
  #exams;
  #rooms;
  #user;
  #navigate;
  #importPaper;
  #ui;
  #isAborted;

  /**
   * @param {{roomIds: import('../services/room-id-reservations.js').RoomIdReservations,
   *          exams: import('../../../api/exams.js').ExamsApi, rooms: import('../services/active-exams.js').ActiveExams,
   *          user: () => object|null, navigate: (path: string, options?: object) => unknown,
   *          importPaper: (roomId: string, paper: object, options: object) => Promise<unknown>,
   *          ui: {toast: Function, toastError: Function}, isAborted?: () => boolean}} deps
   */
  constructor({ roomIds, exams, rooms, user, navigate, importPaper, ui, isAborted = () => false }) {
    this.#roomIds = roomIds;
    this.#exams = exams;
    this.#rooms = rooms;
    this.#user = user;
    this.#navigate = navigate;
    this.#importPaper = importPaper;
    this.#ui = ui;
    this.#isAborted = isAborted;
    this.state = new Store({ reservation: null, reserveFailed: false, paper: null, paperText: '' });
  }

  get reservation() { return this.state.get('reservation'); }

  /** Reserve a (new) room number; without the room registry the server assigns one on create. */
  async reserve() {
    if (!this.#roomIds.available) return this.state.set({ reserveFailed: true });
    this.state.set({ reservation: null, reserveFailed: false });
    try {
      const reservation = await this.#roomIds.reserve();
      if (!this.#isAborted()) this.state.set({ reservation });
    } catch {
      if (!this.#isAborted()) this.state.set({ reserveFailed: true });
    }
    return undefined;
  }

  /**
   * Read a paper export to import after creating.
   * @param {{name: string, text: () => Promise<string>}} file
   * @returns {Promise<object|null>} the paper, or null when the file is not a paper export (already reported)
   */
  async loadPaper(file) {
    try {
      const paper = readPaperFile(await file.text());
      this.state.set({ paper, paperText: paperSummary(file.name, paper) });
      return paper;
    } catch (error) {
      this.state.set({ paper: null, paperText: '' });
      this.#ui.toastError(error, 'That file is not a paper export.');
      return null;
    }
  }

  /**
   * Create the exam, import the chosen paper and open the console.
   * @param {object} request  from createRequest
   * @param {{onStep?: (text: string) => void}} [options]  onStep: import progress
   * @returns {Promise<{error?: string}>} error: shown in the form (nothing was created)
   */
  async create(request, { onStep = () => {} } = {}) {
    let exam;
    try {
      exam = await this.#exams.create(request);
    } catch (failure) {
      if (failure?.code === 'ROOM_ID_TAKEN' || /reservation/i.test(failure?.message ?? '')) this.reserve();
      return { error: lockedFieldsMessage(failure) || failure?.message || 'Could not create the exam.' };
    }
    this.#rooms.remember(this.#user()?.id, { roomId: exam.roomId, role: 'mentor', title: exam.title });
    const paper = this.state.get('paper');
    if (paper) {
      try {
        await this.#importPaper(exam.roomId, paper, { onStep });
      } catch (failure) {
        this.#ui.toastError(failure, 'The exam was created, but the paper could not be imported.');
      }
    }
    this.#ui.toast(`Exam created: room ${formatRoomId(exam.roomId)}`, { kind: 'success' });
    if (!this.#isAborted()) this.#navigate(`/exams/${exam.roomId}`, { replace: true });
    return {};
  }
}
