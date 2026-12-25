/** Platform endpoints (not owned by any one service). */
export class PlatformApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * Which backend services are running.
   * @returns {Promise<{status: string, version: string, services: string[], database: 'ok'|'memory'|'unreachable'}>}
   */
  health() {
    return this.#http.get('/api/v1/health');
  }
}
