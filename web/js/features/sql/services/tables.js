/**
 * SqlTables (feature service): the tables a .sql file sees (its own snapshot
 * when it changed data, otherwise the practice tables, fetched once) and a
 * preview of their rows. Views read tables only through this service.
 */
import { quoteIdent, rowObjects, tablesFromSnapshot } from '../domain/results.js';

export class SqlTables {
  #api;
  #sandboxes;
  #practice = [];
  #promise = null;

  /**
   * @param {{api: import('../../../api/sql.js').SqlApi, sandboxes: import('./sandboxes.js').SqlSandboxes}} deps
   */
  constructor({ api, sandboxes }) {
    this.#api = api;
    this.#sandboxes = sandboxes;
  }

  /** Practice tables [{name, rowCount, columns}] (retried after a failure). */
  practice({ refresh = false } = {}) {
    if (refresh || !this.#promise) {
      this.#promise = this.#api.tables().then((body) => {
        this.#practice = Array.isArray(body?.items) ? body.items : [];
        return this.#practice;
      }).catch((error) => {
        this.#promise = null;
        throw error;
      });
    }
    return this.#promise;
  }

  get practiceLoaded() { return this.#practice; }

  /**
   * Tables for a file without waiting: its snapshot, else practice tables loaded so far.
   * @param {string|null} path
   */
  forFile(path) {
    const snapshot = path ? this.#sandboxes.get(path) : null;
    return snapshot ? tablesFromSnapshot(snapshot) : this.#practice;
  }

  /**
   * The first `limit` rows of a table as objects, from the file's snapshot
   * when it has the table, else from the server (on the file's data).
   * @param {string|null} path the .sql file whose data to read
   * @returns {Promise<object[]>}
   */
  async preview(path, name, limit) {
    const snapshot = path ? this.#sandboxes.get(path) : null;
    if (snapshot?.[name]) return (snapshot[name].rows ?? []).slice(0, limit);
    const request = { query: `SELECT * FROM ${quoteIdent(name)} LIMIT ${limit}`, limit };
    if (snapshot) request.tables = snapshot;
    return rowObjects(await this.#api.query(request));
  }
}
