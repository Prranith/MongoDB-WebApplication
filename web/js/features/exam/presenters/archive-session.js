/**
 * One opened exam archive (presenter, MVP), read entirely in the browser:
 * size check and parsing on open, then the results as an in-memory
 * LeaderboardSource (Strategy shared with the live leaderboard), each
 * student's answers, and the rows for CSV / Excel export. DOM-free: errors
 * go through the injected `ui` port.
 */
import { parseArchive } from '../model/archive.js';
import { exportRows, pageRows } from '../model/leaderboard.js';

export const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;

export class ArchiveSession {
  #ui;
  model = null;

  /** @param {{ui: {toastError: (error: unknown, fallback?: string) => void}}} deps */
  constructor({ ui }) {
    this.#ui = ui;
  }

  get isOpen() { return this.model !== null; }

  /** Read and parse a file; resolves true when an archive is open. */
  async open(file) {
    if (!file) return false;
    if (file.size > MAX_ARCHIVE_BYTES) {
      this.#ui.toastError(new Error('That file is too large to open.'));
      return false;
    }
    try {
      this.model = parseArchive(await file.text());
      return true;
    } catch (error) {
      this.#ui.toastError(error, 'Could not read the archive.');
      return false;
    }
  }

  close() { this.model = null; }

  /** Results paged in memory, in the shape the leaderboard table loads. */
  source() {
    return { load: async (query) => ({ ...pageRows(this.model.rows, query), maxScore: this.model.maxScore }) };
  }

  /** A student's answers from the archive. */
  async submissions(row) { return this.model.submissions[row.studentId] ?? []; }

  /** Rows and a base file name for exporting the results. */
  exportData() {
    return { rows: exportRows(this.model.rows, this.model.maxScore), title: this.model.exam.title };
  }
}
