/**
 * Client for the SQL playground (/api/v1/sql). Public.
 *
 * The sandbox is stateless on the server: send the current `tables` snapshot with each
 * query and keep the `tables` snapshot that comes back. Errors arrive as ApiError code
 * QUERY_FAILED with details {statement}.
 */
export class SqlApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * @param {{query: string, limit?: number, tables?: object}} request
   * @returns {Promise<{columns, rows, rowCount, affectedRows, operation, statements, durationMs, truncated, tables}>}
   */
  query(request, { signal } = {}) {
    return this.#http.post('/api/v1/sql/queries', request, { signal });
  }

  /** Practice tables: {items: [{name, rowCount, columns: [{name, type}]}]} */
  tables() {
    return this.#http.get('/api/v1/sql/tables');
  }
}
