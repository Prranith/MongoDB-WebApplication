/**
 * Presenter (MVP) for the "Security" tab: change the password and delete the
 * account, through the AccountService. DOM-free.
 *
 * View port: showProblems(problems), clearProblems(), busy(label) → restore(),
 * passwordChanged(message), confirmDelete() → Promise<boolean>,
 * deleting(boolean), isConnected (whether the tab is still shown).
 */
import { validatePasswordChange } from '../model/validation.js';
import { submitForm } from './form-submission.js';

export class SecurityPresenter {
  #account;
  #view;
  #notify;
  #navigate;

  /**
   * @param {object} deps
   * @param {Pick<import('../services/account-service.js').AccountService, 'changePassword'|'deleteAccount'>} deps.account
   * @param {object} deps.view
   * @param {{message: Function, failure: (error: unknown, fallback: string) => void}} deps.notify
   * @param {(path: string, options?: object) => void} deps.navigate
   */
  constructor({ account, view, notify, navigate }) {
    this.#account = account;
    this.#view = view;
    this.#notify = notify;
    this.#navigate = navigate;
  }

  /** @param {{currentPassword: string, newPassword: string, confirm: string}} values */
  changePassword(values) {
    return submitForm(this.#view, {
      problems: validatePasswordChange(values),
      busy: 'Changing password…',
      request: () => this.#account.changePassword({ currentPassword: values.currentPassword, newPassword: values.newPassword }),
      done: () => this.#view.passwordChanged('Password changed successfully. Your other sessions were signed out.'),
    });
  }

  async deleteAccount() {
    if (!(await this.#view.confirmDelete())) return false;
    this.#view.deleting(true);
    try {
      await this.#account.deleteAccount();
    } catch (error) {
      if (!this.#view.isConnected) return false;
      this.#view.deleting(false);
      this.#notify.failure(error, 'Unable to delete account.');
      return false;
    }
    this.#notify.message('Your account was deleted.', 'success');
    this.#navigate('/', { replace: true });
    return true;
  }
}
