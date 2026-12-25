/**
 * The error every API call throws, built from the platform's error envelope
 * {"error": {code, message, details}} (docs/api-guidelines.md).
 *
 * Pattern: Factory Method (ApiError.fromEnvelope) mapping a transport
 * response to a typed domain error.
 */
export class ApiError extends Error {
  constructor({ status, code, message, details = {}, correlationId = '' }) {
    super(message || 'Request failed');
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'HTTP_ERROR';
    this.details = details;
    this.correlationId = correlationId;
  }

  get isNetwork() {
    return this.status === 0;
  }

  /**
   * @param {number} status
   * @param {*} body       parsed response body (may hold `error`)
   * @param {Headers|{get: Function}} [headers]
   */
  static fromEnvelope(status, body, headers) {
    const error = body?.error ?? {};
    return new ApiError({
      status,
      code: error.code,
      message: error.message ?? `Request failed (HTTP ${status})`,
      details: error.details ?? {},
      correlationId: headers?.get?.('X-Correlation-ID') ?? '',
    });
  }
}

/** The error for "the server could not be reached" (status 0, code NETWORK). */
export const networkError = (message = 'Could not reach the server. Check your connection.') =>
  new ApiError({ status: 0, code: 'NETWORK', message });
