/**
 * Presenter (MVP) for /reset-password: validate the new password, reset it
 * through the Authenticator, and send the person on to sign in. DOM-free.
 *
 * View port: showProblems(problems), clearProblems(), busy(label) → restore(), status(text, kind).
 */
import { validateReset } from '../model/validation.js';
import { problemsFrom } from './form-submission.js';

export class ResetPasswordPresenter {
  #token;
  #auth;
  #view;
  #navigate;
  #openDialog;

  /**
   * @param {object} deps
   * @param {string} deps.token from the emailed link
   * @param {Pick<import('../services/authenticator.js').Authenticator, 'resetPassword'>} deps.authenticator
   * @param {object} deps.view
   * @param {(path: string, options?: object) => void} deps.navigate
   * @param {(options: object) => void} deps.openDialog opens the auth dialog
   */
  constructor({ token, authenticator, view, navigate, openDialog }) {
    this.#token = token;
    this.#auth = authenticator;
    this.#view = view;
    this.#navigate = navigate;
    this.#openDialog = openDialog;
  }

  /** Whether the page has a token to use (otherwise it offers a new link). */
  get hasToken() {
    return Boolean(this.#token);
  }

  /** Go home and open the dialog in a mode ('signin' | 'forgot'). */
  leave(mode, message) {
    this.#navigate('/', { replace: true });
    this.#openDialog({ mode, message });
  }

  /** @param {{password: string, confirm: string}} values */
  async submit({ password, confirm }) {
    const problems = validateReset({ token: this.#token, password, confirm });
    if (problems) {
      this.#view.showProblems(problems);
      return false;
    }
    this.#view.clearProblems();
    const restore = this.#view.busy('Updating password…');
    try {
      await this.#auth.resetPassword({ token: this.#token, newPassword: password });
    } catch (error) {
      restore();
      this.#view.showProblems(problemsFrom(error));
      if (error?.code === 'RESET_TOKEN_INVALID') this.#view.status(`${error.message} Request a new link from "Forgot password?".`, 'error');
      return false;
    }
    this.leave('signin', 'Password updated. You can now sign in.');
    return true;
  }
}
