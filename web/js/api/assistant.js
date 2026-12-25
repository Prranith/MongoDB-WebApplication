/** Client for the AI assistant (/api/v1/assistant). Needs sign-in. */
export class AssistantApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * @param {{code: string, language?: string, filename?: string, instruction?: string, autoFix?: boolean}} request
   * @returns {Promise<{provider, summary, suggestion, correctedCode, lineNotes: {line, note}[]}>}
   */
  review(request, { signal } = {}) {
    return this.#http.post('/api/v1/assistant/reviews', request, { signal });
  }
}
