/**
 * Presenter (MVP) for the "Preferences" tab: saves notification and
 * visibility choices through the AccountService. DOM-free.
 *
 * View port: status(text, kind), busy(label) → restore(), showProblems, clearProblems.
 */
import { authErrorMessage } from '../model/errors.js';
import { submitForm } from './form-submission.js';

/** The stored preferences with their defaults, as the form shows them. */
export function preferenceValues(preferences = {}) {
  return {
    emailNotifications: preferences.emailNotifications !== false,
    assessmentReminders: preferences.assessmentReminders !== false,
    profileVisibility: preferences.profileVisibility === 'public' ? 'public' : 'members',
  };
}

export class PreferencesPresenter {
  #account;
  #view;
  #notify;

  /**
   * @param {object} deps
   * @param {Pick<import('../services/account-service.js').AccountService, 'user'|'savePreferences'>} deps.account
   * @param {object} deps.view
   * @param {{message: (text: string, kind?: string) => void}} deps.notify
   */
  constructor({ account, view, notify }) {
    this.#account = account;
    this.#view = view;
    this.#notify = notify;
  }

  /** The values to show when the tab opens. */
  initial() {
    return preferenceValues(this.#account.user?.preferences ?? {});
  }

  /** @param {{emailNotifications: boolean, assessmentReminders: boolean, profileVisibility: string}} preferences */
  save(preferences) {
    return submitForm(this.#view, {
      clear: false,
      busy: 'Saving…',
      request: () => this.#account.savePreferences(preferences),
      done: () => {
        this.#view.status('Preferences saved.', 'success');
        this.#notify.message('Preferences saved.', 'success');
      },
      failed: (error) => this.#view.status(authErrorMessage(error), 'error'),
    });
  }
}
