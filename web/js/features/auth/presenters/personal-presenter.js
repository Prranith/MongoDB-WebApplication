/**
 * Presenter (MVP) for the "Personal information" tab: works out what changed,
 * validates it and saves it through the AccountService. DOM-free.
 *
 * View port: status(text, kind), showProblems(problems), clearProblems(), busy(label) → restore().
 */
import { changedFields } from '../model/profile.js';
import { validateProfile } from '../model/validation.js';
import { submitForm } from './form-submission.js';

export class PersonalPresenter {
  #account;
  #view;
  #notify;

  /**
   * @param {object} deps
   * @param {Pick<import('../services/account-service.js').AccountService, 'user'|'updateProfile'>} deps.account
   * @param {object} deps.view
   * @param {{message: (text: string, kind?: string) => void}} deps.notify
   */
  constructor({ account, view, notify }) {
    this.#account = account;
    this.#view = view;
    this.#notify = notify;
  }

  /** @param {{name: string, phone: string, college: string, bio: string}} edited */
  async save(edited) {
    const patch = changedFields(this.#account.user, edited);
    if (!Object.keys(patch).length) {
      this.#view.status('Nothing to save.', 'info');
      return false;
    }
    return submitForm(this.#view, {
      problems: validateProfile(patch),
      busy: 'Saving changes…',
      request: () => this.#account.updateProfile(patch),
      done: () => {
        this.#view.status('Changes saved.', 'success');
        this.#notify.message('Profile saved.', 'success');
      },
    });
  }
}
