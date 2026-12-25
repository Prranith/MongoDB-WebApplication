/**
 * Client for the sandboxed code runner (/api/v1/executions). Public: works before sign-in.
 *
 * A run is job-backed. The HttpClient follows a 202 {job} until it finishes, so callers
 * always receive the final result.
 */
export class ExecutionsApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * Run one program.
   * @param {{language: string, source: string, stdin?: string, filename?: string}} request
   * @param {{onProgress?: (event) => void, signal?: AbortSignal}} [options]
   * @returns {Promise<{language, status, stdout, stderr, output, exitCode, durationMs, engine}>}
   *   status: ok | runtime_error | timeout | compile_error | restricted | unsupported | unavailable | not_run
   */
  run(request, { onProgress, signal } = {}) {
    return this.#http.post('/api/v1/executions', request, { stream: Boolean(onProgress), onProgress, signal });
  }

  /** Languages this server runs: {items: [{id, label, ready}], total}. */
  languages() {
    return this.#http.get('/api/v1/executions/languages');
  }

  /**
   * Probe each runtime with a constant program (cached on the server for 60 s).
   * @param {{languages?: string[], wait?: boolean}} [options]
   */
  health({ languages = [], wait = false } = {}) {
    return this.#http.get('/api/v1/executions/health', {
      query: { lang: languages.join(',') || undefined, wait: wait ? '1' : undefined },
    });
  }
}
