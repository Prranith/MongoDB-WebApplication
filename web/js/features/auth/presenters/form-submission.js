/**
 * The shared shape of an account form save (Template Method): check the
 * values, mark the form busy, send the request, then report success or the
 * server's problems. Presenters fill in the steps; the view is passive.
 *
 * The form view port: showProblems(problems), clearProblems(), busy(label) → restore().
 */
import { authErrorMessage, fieldErrors } from '../model/errors.js';

/** Field and summary problems from a failed request (an ApiError envelope). */
export const problemsFrom = (error) => ({ message: authErrorMessage(error), fields: fieldErrors(error) });

/**
 * @param {{showProblems: Function, clearProblems: Function, busy: (label: string) => () => void}} view
 * @param {object} steps
 * @param {object|null} [steps.problems] validation problems; when set nothing is sent
 * @param {boolean} [steps.clear=true] clear earlier problems before sending
 * @param {string} steps.busy label for the submit button while sending
 * @param {() => Promise<any>} steps.request
 * @param {(result: any) => void} [steps.done] after success (the form is usable again)
 * @param {(error: unknown) => void} [steps.failed] after failure; default: show the server's problems
 * @returns {Promise<boolean>} whether the request succeeded
 */
export async function submitForm(view, { problems = null, clear = true, busy, request, done, failed }) {
  if (problems) {
    view.showProblems(problems);
    return false;
  }
  if (clear) view.clearProblems();
  const restore = view.busy(busy);
  try {
    const result = await request();
    restore();
    done?.(result);
    return true;
  } catch (error) {
    restore();
    if (failed) failed(error);
    else view.showProblems(problemsFrom(error));
    return false;
  }
}
