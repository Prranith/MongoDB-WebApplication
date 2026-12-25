/**
 * Runs SQL for a file against its own sandbox and keeps the snapshot the
 * server returns when the file changed data.
 */
import { shouldKeepSnapshot } from '../domain/results.js';

const MAX_LIMIT = 1000;

export class SqlExecutor {
  #api;
  #sandboxes;

  /**
   * @param {{api: import('../../../api/sql.js').SqlApi, sandboxes: import('./sandboxes.js').SqlSandboxes}} deps
   */
  constructor({ api, sandboxes }) {
    this.#api = api;
    this.#sandboxes = sandboxes;
  }

  get sandboxes() { return this.#sandboxes; }

  /**
   * @param {string} path the file whose sandbox to use
   * @param {string} query
   * @param {{maxResults?: number, signal?: AbortSignal}} [options]
   * @returns {Promise<{result: object, persisted: boolean}>} persisted=false: kept for this session only
   */
  async execute(path, query, { maxResults = 500, signal } = {}) {
    const tables = this.#sandboxes.get(path);
    const limit = Math.min(MAX_LIMIT, Math.max(1, Number(maxResults) || 500));
    const request = { query, limit };
    if (tables) request.tables = tables;
    const result = await this.#api.query(request, { signal });
    let persisted = true;
    if (result?.tables && shouldKeepSnapshot({ hadSnapshot: Boolean(tables), operation: result.operation, query })) {
      persisted = this.#sandboxes.set(path, result.tables);
    }
    return { result, persisted };
  }
}
