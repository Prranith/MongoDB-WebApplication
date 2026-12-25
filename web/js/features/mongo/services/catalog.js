/**
 * MongoCatalog (feature service, Observer via onChange): what collections
 * exist (practice data from the server plus the user's own uploads, kept in
 * browser storage per account), their schemas and sample documents. Custom
 * collections shadow practice ones of the same name, exactly as the server
 * applies them. Views read collections only through this service.
 */
import { EventBus } from '../../../core/events.js';
import { legacyStorage } from '../../../core/storage.js';
import {
  DatasetError, MAX_CUSTOM_COLLECTIONS, MAX_SENT_DOCUMENTS, documentCount, referencedCollections,
} from '../domain/custom-collections.js';
import { inferSchema } from '../domain/schema.js';

const KEY = 'collections';
const LEGACY_KEY = 'mongosandbox_custom_collections';

/** Short descriptions for the bundled collections (old completion list). */
export const PRACTICE_DESCRIPTIONS = Object.freeze({
  users: 'customer profile accounts',
  orders: 'purchase orders',
  inventory: 'product stock levels',
  shipments: 'delivery tracking',
  elite: 'premium subscriber transactions',
});

export class MongoCatalog {
  #api;
  #workbench = null;
  #practice = [];
  #practicePromise = null;
  #custom = {};
  #events = new EventBus();

  /** @param {{api: import('../../../api/mongo.js').MongoApi}} deps */
  constructor({ api }) {
    this.#api = api;
  }

  /** Bind to the workspace; reloads custom collections when the account changes. */
  attach(workbench) {
    this.#workbench = workbench;
    this.#loadCustom();
    workbench.on('account', () => { this.#loadCustom(); this.#emit(); });
  }

  /** Subscribe to changes of either list. @returns {() => void} */
  onChange(handler) {
    return this.#events.on('change', handler);
  }

  /** Practice collections [{name, count}] (fetched once; retried after a failure). */
  practice({ refresh = false } = {}) {
    if (refresh || !this.#practicePromise) {
      this.#practicePromise = this.#api.collections().then((body) => {
        this.#practice = Array.isArray(body?.items) ? body.items : [];
        this.#emit();
        return this.#practice;
      }).catch((error) => {
        this.#practicePromise = null;
        throw error;
      });
    }
    return this.#practicePromise;
  }

  /** Practice collections already loaded (no request). */
  get practiceLoaded() { return this.#practice; }

  /** The user's collections {name: documents}. */
  get custom() { return this.#custom; }

  isCustom(name) { return Object.hasOwn(this.#custom, name); }

  /**
   * Everything a query can name, for completion and the explorer.
   * @returns {{name: string, count: number, custom: boolean, shadows: boolean, description?: string}[]}
   */
  collections() {
    const practice = new Set(this.#practice.map((item) => item.name));
    const own = Object.entries(this.#custom).map(([name, docs]) => ({ name, count: docs.length, custom: true, shadows: practice.has(name) }));
    const bundled = this.#practice
      .filter((item) => !this.isCustom(item.name))
      .map((item) => ({ name: item.name, count: item.count, custom: false, shadows: false, description: PRACTICE_DESCRIPTIONS[item.name] }));
    return [...own, ...bundled].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Store (or replace) a custom collection.
   * @throws {DatasetError} over the limits or when browser storage is full
   */
  save(name, documents) {
    const next = { ...this.#custom, [name]: documents };
    if (Object.keys(next).length > MAX_CUSTOM_COLLECTIONS) {
      throw new DatasetError(`You can keep at most ${MAX_CUSTOM_COLLECTIONS} custom collections. Delete one first.`);
    }
    if (documentCount(next) > MAX_SENT_DOCUMENTS) {
      throw new DatasetError(`Your collections may hold at most ${MAX_SENT_DOCUMENTS.toLocaleString()} documents in total. Delete one first.`);
    }
    if (!this.#store()?.set(KEY, next)) {
      throw new DatasetError('Browser storage is full, so the collection could not be saved. Delete a collection or some files and try again.');
    }
    this.#custom = next;
    this.#emit();
  }

  remove(name) {
    if (!this.isCustom(name)) return;
    const next = { ...this.#custom };
    delete next[name];
    this.#store()?.set(KEY, next);
    this.#custom = next;
    this.#emit();
  }

  /** Field types of one of the user's collections (inferred), or null for practice data. */
  customSchema(name) {
    return this.isCustom(name) ? inferSchema(this.#custom[name]) : null;
  }

  /** Field types of any collection: inferred for the user's own, from the server for practice data. */
  async schema(name) {
    const own = this.customSchema(name);
    if (own) return own;
    return (await this.#api.schema(name))?.fields ?? {};
  }

  /** The first `limit` documents of a collection. */
  async sample(name, limit) {
    if (this.isCustom(name)) return this.#custom[name].slice(0, limit);
    return (await this.#api.sample(name, { limit }))?.documents ?? [];
  }

  /** The custom collections a query references (only those are sent). */
  forQuery(query) {
    return referencedCollections(query, this.#custom);
  }

  #store() {
    return this.#workbench?.storage('mongo') ?? null;
  }

  #loadCustom() {
    const store = this.#store();
    let value = store?.get(KEY, null);
    if (value === null && store) {
      value = legacyStorage.json(`${LEGACY_KEY}:${this.#workbench.accountId()}`) ?? {};
      if (Object.keys(value).length) store.set(KEY, value);
    }
    this.#custom = sanitize(value);
  }

  #emit() {
    this.#events.emit('change', {});
  }
}

function sanitize(value) {
  const out = {};
  if (!value || typeof value !== 'object') return out;
  for (const [name, docs] of Object.entries(value)) {
    if (Array.isArray(docs)) out[name] = docs.filter((doc) => doc && typeof doc === 'object' && !Array.isArray(doc));
  }
  return out;
}

