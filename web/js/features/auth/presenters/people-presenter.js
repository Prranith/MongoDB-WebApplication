/**
 * Presenter (MVP) for the "Discover people" tab: debounced-by-the-view search
 * with paging, ignoring answers to older queries, and the profile preview.
 * DOM-free; reads through the PeopleDirectory.
 *
 * View port: showEmpty(), showSearching(), showResults(people, {append}),
 * showSearchError(message), setMore(boolean), clearQuery(),
 * showPreviewLoading(), showPreview(profile), showPreviewFailed(), hidePreview(),
 * isConnected (whether the tab is still shown).
 */
export class PeoplePresenter {
  #people;
  #view;
  #query = '';
  #cursor = null;
  #sequence = 0; // ignore responses to older queries

  /**
   * @param {object} deps
   * @param {Pick<import('../services/people-directory.js').PeopleDirectory, 'search'|'profile'>} deps.people
   * @param {object} deps.view
   */
  constructor({ people, view }) {
    this.#people = people;
    this.#view = view;
  }

  get query() {
    return this.#query;
  }

  /** The search box changed (already debounced by the view). */
  setQuery(value) {
    this.#query = String(value ?? '').trim();
    return this.search();
  }

  more() {
    return this.search({ append: true });
  }

  clear() {
    this.#view.clearQuery();
    this.#query = '';
    this.#view.hidePreview();
    return this.search();
  }

  async search({ append = false } = {}) {
    const mine = ++this.#sequence;
    if (!this.#query) {
      this.#view.showEmpty();
      this.#view.setMore(false);
      return;
    }
    if (!append) this.#view.showSearching();
    try {
      const page = await this.#people.search(this.#query, { cursor: append ? this.#cursor : undefined });
      if (mine !== this.#sequence || !this.#view.isConnected) return;
      this.#cursor = page.nextCursor ?? null;
      this.#view.showResults(page.items ?? [], { append });
      this.#view.setMore(Boolean(this.#cursor));
    } catch (error) {
      if (mine !== this.#sequence) return;
      this.#view.showSearchError(error?.message || 'Search failed.');
      this.#view.setMore(false);
    }
  }

  async show(userId) {
    this.#view.showPreviewLoading();
    try {
      this.#view.showPreview(await this.#people.profile(userId));
    } catch {
      this.#view.showPreviewFailed();
    }
  }

  closePreview() {
    this.#view.hidePreview();
  }

  /** The tab closed: late answers are dropped. */
  dispose() {
    this.#sequence += 1;
  }
}
