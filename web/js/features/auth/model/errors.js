/** Turning API errors into what the auth forms show. Pure. */

/**
 * Per-field messages from a 422 envelope (details.fields: [{field, message}]).
 * @param {{details?: {fields?: {field: string, message: string}[]}}} error
 * @returns {Record<string, string>}
 */
export function fieldErrors(error) {
  const fields = Array.isArray(error?.details?.fields) ? error.details.fields : [];
  return Object.fromEntries(fields.filter((f) => f?.field).map((f) => [f.field, String(f.message ?? '')]));
}

/**
 * The sentence to show for an auth request failure.
 * @param {{code?: string, message?: string, details?: object}} error
 * @returns {string}
 */
export function authErrorMessage(error) {
  if (error?.code === 'INVALID_CODE' && Number.isInteger(error.details?.attemptsRemaining)) {
    const left = error.details.attemptsRemaining;
    return left > 0
      ? `Incorrect verification code. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`
      : 'Incorrect verification code. Request a new code to try again.';
  }
  return error?.message || 'Something went wrong. Please try again.';
}
