/**
 * The "shell.nav" extension point: features add header entries here and the
 * header re-renders. Pure (no DOM), so it is unit-tested.
 */

/**
 * @typedef {import('../../../core/context.js').NavItem} NavItem
 */

export class NavRegistry {
  /** @type {Map<string, NavItem>} */
  #items = new Map();
  #listeners = new Set();

  /**
   * Add an entry, or replace the one with the same id.
   * @param {NavItem} item
   */
  add(item) {
    if (!item?.id || !item.label || !item.href) throw new Error('A nav item needs an id, label and href');
    this.#items.set(item.id, { order: 100, ...item });
    for (const listener of [...this.#listeners]) listener(this.items);
  }

  /** @returns {NavItem[]} sorted by order, then label. */
  get items() {
    return [...this.#items.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  }

  /**
   * Listen to additions; returns an unsubscribe function.
   * @param {(items: NavItem[]) => void} listener
   */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

/**
 * The id of the entry a path belongs to: the longest href that equals the
 * path or is a parent segment of it ("/exams" matches "/exams/123").
 * @param {NavItem[]} items
 * @param {string} path
 * @returns {string|null}
 */
export function activeNavId(items, path) {
  const clean = (path || '/').replace(/\/+$/, '') || '/';
  let best = null;
  for (const item of items) {
    const href = item.href.replace(/\/+$/, '') || '/';
    const matches = href === '/' ? clean === '/' : clean === href || clean.startsWith(`${href}/`);
    if (matches && (!best || href.length > best.href.length)) best = { id: item.id, href };
  }
  return best?.id ?? null;
}
