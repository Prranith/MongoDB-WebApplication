/**
 * A string-keyed registry features use to offer extension points to each other.
 *
 * Pattern: Registry / Service Locator scoped to extension points. Names and
 * contracts live in ../contracts/extensions.js; a consumer must cope with a
 * missing provider (get() returns null: Null Object behaviour).
 */
export class Extensions {
  #items = new Map();

  provide(key, value) {
    if (this.#items.has(key)) throw new Error(`Extension "${key}" is already provided`);
    this.#items.set(key, value);
  }

  get(key) {
    return this.#items.get(key) ?? null;
  }

  has(key) {
    return this.#items.has(key);
  }
}
