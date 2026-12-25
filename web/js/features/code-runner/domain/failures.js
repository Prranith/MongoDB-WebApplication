/**
 * Why a run request failed (pure, Strategy list): each rule recognises one
 * kind of request error and describes it for the console. The first rule
 * that matches wins; the last one is the catch-all.
 */

/**
 * @typedef {{status: string, kind: 'error'|'warning', title: string, message: string}} RequestFailure
 * @typedef {{matches: (error: any) => boolean, describe: (error: any) => RequestFailure}} FailureRule
 */

/** @type {FailureRule[]} */
export const FAILURE_RULES = Object.freeze([
  {
    matches: (error) => Boolean(error?.isNetwork),
    describe: () => ({ status: 'unavailable', kind: 'error', title: 'Server unreachable', message: 'Could not reach the execution service. Check your connection and try again.' }),
  },
  {
    matches: (error) => error?.status === 429 || error?.code === 'RATE_LIMITED',
    describe: (error) => ({ status: 'rate_limited', kind: 'warning', title: 'Slow down', message: error.message || 'Too many runs in a short time. Your code was not run; try again shortly.' }),
  },
  {
    matches: (error) => error?.status === 413,
    describe: (error) => ({ status: 'too_large', kind: 'error', title: 'Too large', message: error.message || 'The program or its input is too large.' }),
  },
  {
    matches: (error) => error?.status === 503,
    describe: (error) => ({ status: 'unavailable', kind: 'warning', title: 'Execution unavailable', message: error.message || 'Code execution is not available right now.' }),
  },
  {
    matches: () => true,
    describe: (error) => ({ status: 'error', kind: 'error', title: 'Run failed', message: error?.message || 'The program could not be run.' }),
  },
]);

/** @returns {RequestFailure} */
export function describeRequestFailure(error, rules = FAILURE_RULES) {
  return rules.find((rule) => rule.matches(error)).describe(error);
}
