/**
 * The backend services that are running (from GET /api/v1/health), as a
 * read-only catalog features receive as ctx.services.
 *
 * Pattern: Immutable Value Object / read-only Catalog (Interface Segregation:
 * features can ask, never change).
 */
export class ServiceCatalog {
  #names;
  #list;

  /** @param {Iterable<string>} [names] */
  constructor(names = []) {
    this.#names = new Set(names);
    this.#list = Object.freeze([...this.#names]);
    Object.freeze(this);
  }

  /** @param {string} name @returns {boolean} */
  has(name) {
    return this.#names.has(name);
  }

  /** @returns {readonly string[]} */
  get list() {
    return this.#list;
  }
}
