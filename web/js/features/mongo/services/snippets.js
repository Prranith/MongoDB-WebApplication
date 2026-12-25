/**
 * Built-in query snippets from the server, fetched once and shared by the
 * snippets section and the completion hint.
 */

export class SnippetLibrary {
  #api;
  #items = [];
  #promise = null;

  /** @param {{api: import('../../../api/mongo.js').MongoApi}} deps */
  constructor({ api }) {
    this.#api = api;
  }

  /** @returns {Promise<{name, prefix, body, description, category, tags}[]>} */
  load() {
    if (!this.#promise) {
      this.#promise = this.#api.snippets().then((body) => {
        this.#items = Array.isArray(body?.items) ? body.items : [];
        return this.#items;
      }).catch((error) => {
        this.#promise = null;
        throw error;
      });
    }
    return this.#promise;
  }

  /** Snippets already loaded (no request). */
  get loaded() { return this.#items; }
}

/**
 * Group and filter snippets for display (pure).
 * @returns {{category: string, items: object[]}[]}
 */
export function groupSnippets(items, filter = '') {
  const needle = filter.trim().toLowerCase();
  const groups = new Map();
  for (const item of items) {
    const haystack = [item.name, item.prefix, item.description, item.category, ...(item.tags ?? [])].join(' ').toLowerCase();
    if (needle && !haystack.includes(needle)) continue;
    const category = item.category || 'General';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(item);
  }
  return [...groups].map(([category, list]) => ({ category, items: list }));
}
