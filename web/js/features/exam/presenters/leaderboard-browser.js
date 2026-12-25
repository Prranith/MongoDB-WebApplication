/**
 * Paging, sorting and searching one results table (presenter, MVP). The
 * rows come from a LeaderboardSource (Strategy): the live leaderboard pages
 * on the server, an archive pages in memory, and this class does not care
 * which. A newer load cancels the one in flight, so a slow answer never
 * overwrites a newer page. State is an observable Store the view renders.
 *
 * @typedef {object} LeaderboardSource
 * @property {(query: {sort: string, q: string, offset: number, limit: number, signal?: AbortSignal}) =>
 *   Promise<{items: object[], total: number, offset: number, maxScore: number}>} load
 */
import { Store } from '../../../core/store.js';
import { lastPageOffset, PAGE_SIZE } from '../model/leaderboard.js';

const isAbort = (error) => error?.name === 'AbortError';

export class LeaderboardBrowser {
  #source;
  #pageSize;
  #controller = null;

  /** @param {{source: LeaderboardSource, pageSize?: number}} options */
  constructor({ source, pageSize = PAGE_SIZE }) {
    this.#source = source;
    this.#pageSize = pageSize;
    this.state = new Store({ sort: 'score', q: '', offset: 0, total: 0, maxScore: 0, items: [], error: '', loads: 0 });
  }

  /** The rows on screen and the active query (for exports). */
  rows() { return [...this.state.get('items')]; }
  query() { return { sort: this.state.get('sort'), q: this.state.get('q') }; }
  find(studentId) { return this.state.get('items').find((row) => row.studentId === studentId); }

  /** "first–last of total" numbers and which pager buttons are usable. */
  range() {
    const { offset, items, total } = this.state.state;
    const last = Math.min(offset + items.length, total);
    return { first: total ? offset + 1 : 0, last, total, atStart: offset <= 0, atEnd: last >= total };
  }

  async refresh() {
    this.#controller?.abort();
    const controller = new AbortController();
    this.#controller = controller;
    const { sort, q, offset } = this.state.state;
    try {
      const page = await this.#source.load({ sort, q, offset, limit: this.#pageSize, signal: controller.signal });
      this.state.set({ items: page.items ?? [], total: page.total ?? 0, offset: page.offset ?? offset,
        maxScore: page.maxScore ?? 0, error: '', loads: this.state.get('loads') + 1 });
    } catch (error) {
      if (isAbort(error)) return;
      this.state.set({ error: error?.message || 'Could not load the results.', loads: this.state.get('loads') + 1 });
    }
  }

  go(offset) {
    this.state.set({ offset: Math.max(0, offset) });
    return this.refresh();
  }

  search(q) {
    this.state.set({ q: q.trim() });
    return this.go(0);
  }

  sortBy(sort) {
    this.state.set({ sort });
    return this.go(0);
  }

  first() { return this.go(0); }
  previous() { return this.go(this.state.get('offset') - this.#pageSize); }
  next() { return this.go(this.state.get('offset') + this.#pageSize); }
  last() { return this.go(lastPageOffset(this.state.get('total'), this.#pageSize)); }

  destroy() { this.#controller?.abort(); }
}
