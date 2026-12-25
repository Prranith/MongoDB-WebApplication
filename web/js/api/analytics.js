/**
 * Client for the analytics service (/api/v1/analytics). All endpoints are
 * public: the home page loads before sign-in.
 *
 * summary: {launches, uniqueVisitors, activeUsers, queries, schemaViews,
 *           collectionViews: {[collection]: count}}
 */
export class AnalyticsApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * Records a visit and returns the counters summary.
   * @param {string} clientId 8-64 characters, stable per browser
   */
  recordLaunch(clientId) {
    return this.#http.post('/api/v1/analytics/launches', { clientId });
  }

  /** Keeps the visitor counted as active. 204. */
  heartbeat(clientId) {
    return this.#http.post('/api/v1/analytics/heartbeats', { clientId });
  }

  /** Current counters (see the summary shape above). */
  summary() {
    return this.#http.get('/api/v1/analytics/summary');
  }
}
