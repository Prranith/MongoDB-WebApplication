/**
 * Cursor-paged lists ("Load older") that cooperate with live refresh.
 *
 * Live refresh reloads only the first page. Once the operator has loaded
 * older pages the list is "extended" and left alone by live refresh (so rows
 * do not jump while they read) until an explicit reset (Refresh button,
 * filter change).
 */
export class CursorList {
  #fetchPage;
  #generation = 0;

  /**
   * @param {(cursor: string|null) => Promise<{items: object[], nextCursor?: string|null}>} fetchPage
   */
  constructor(fetchPage) {
    this.#fetchPage = fetchPage;
    this.items = [];
    this.next = null;
    this.extended = false;
    this.total = null;
  }

  /**
   * Load the first page.
   * @param {{reset?: boolean}} [options] reset: also reload an extended list
   * @returns {Promise<boolean>} whether the list changed
   */
  async load({ reset = false } = {}) {
    if (this.extended && !reset) return false;
    const generation = ++this.#generation;
    const page = await this.#fetchPage(null);
    if (generation !== this.#generation) return false; // a newer load won
    this.items = page.items ?? [];
    this.next = page.nextCursor ?? null;
    this.total = page.total ?? null;
    this.extended = false;
    return true;
  }

  /**
   * Append the next (older) page.
   * @returns {Promise<boolean>} whether rows were appended
   */
  async more() {
    if (!this.next) return false;
    const generation = this.#generation;
    const page = await this.#fetchPage(this.next);
    if (generation !== this.#generation) return false; // reset meanwhile
    this.items = this.items.concat(page.items ?? []);
    this.next = page.nextCursor ?? null;
    if (page.total !== undefined) this.total = page.total;
    this.extended = true;
    return true;
  }

  get hasMore() {
    return Boolean(this.next);
  }
}
