/**
 * Client for the MongoDB playground (/api/v1/mongo). Public.
 *
 * Query errors arrive as ApiError code QUERY_FAILED with details {position, line, column}.
 */
export class MongoApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /** {items: [{name, count}]} */
  collections() {
    return this.#http.get('/api/v1/mongo/collections');
  }

  /** {collection, count, fields: {path: [types]}} */
  schema(name) {
    return this.#http.get(`/api/v1/mongo/collections/${encodeURIComponent(name)}/schema`);
  }

  /** {collection, documents} (limit 1..50) */
  sample(name, { limit = 5 } = {}) {
    return this.#http.get(`/api/v1/mongo/collections/${encodeURIComponent(name)}/sample`, { query: { limit } });
  }

  /**
   * Run a shell-style query, e.g. `db.students.find({age: {$gt: 20}})`.
   * @param {{query: string, limit?: number, collections?: Record<string, object[]>}} request
   *   collections: the user's own data (Extended JSON); it shadows the practice data.
   * @returns {Promise<{documents, count, operation, collection, durationMs, truncated, translated}>}
   */
  query(request, { signal } = {}) {
    return this.#http.post('/api/v1/mongo/queries', request, { signal });
  }

  /** Editor snippets: {items: [{name, prefix, body, description, category, tags}]} */
  snippets() {
    return this.#http.get('/api/v1/mongo/snippets');
  }
}
