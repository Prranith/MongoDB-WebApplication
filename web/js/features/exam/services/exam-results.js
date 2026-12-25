/**
 * Reading an exam's results: leaderboard pages (as a LeaderboardSource), every
 * row for exports, and one participant's answers. DOM-free.
 */
const EXPORT_PAGE = 1000;

export class ExamResults {
  #exams;

  /** @param {{exams: import('../../../api/exams.js').ExamsApi}} deps */
  constructor({ exams }) {
    this.#exams = exams;
  }

  /** One leaderboard page; an empty search is not sent. */
  page(roomId, { q, ...query } = {}, { signal } = {}) {
    return this.#exams.leaderboard(roomId, { ...query, q: q || undefined }, { signal });
  }

  /** A LeaderboardSource for views/shared/leaderboard-table.js; `onPage` sees each page loaded. */
  source(roomId, { onPage = () => {} } = {}) {
    return {
      load: async ({ signal, ...query }) => {
        const page = await this.page(roomId, query, { signal });
        onPage(page);
        return page;
      },
    };
  }

  /** Every row of the leaderboard, page by page. */
  async allRows(roomId, sort) {
    const rows = [];
    let maxScore = 0;
    for (let offset = 0; ; offset += EXPORT_PAGE) {
      const page = await this.#exams.leaderboard(roomId, { limit: EXPORT_PAGE, offset, sort });
      rows.push(...(page.items ?? []));
      maxScore = page.maxScore ?? maxScore;
      if (!page.hasMore || !page.items?.length) break;
    }
    return { rows, maxScore };
  }

  /** A participant's leaderboard row, or null when it cannot be found or read. */
  async findRow(roomId, studentId) {
    try {
      return (await this.allRows(roomId, 'score')).rows.find((r) => r.studentId === studentId) ?? null;
    } catch {
      return null;
    }
  }

  /** A participant's submissions. */
  async submissions(roomId, studentId) {
    return (await this.#exams.submissions(roomId, studentId)).items ?? [];
  }

  /** The full archive (paper, datasets, answers and results). */
  archive(roomId) {
    return this.#exams.archive(roomId);
  }
}
