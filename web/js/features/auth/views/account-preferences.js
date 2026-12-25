/**
 * Account tab: notification and visibility preferences.
 * Passive View of the PreferencesPresenter (MVP).
 */
import { $, html, on, render } from '../../../core/dom.js';
import { PreferencesPresenter } from '../presenters/preferences-presenter.js';
import { formPort } from './form-feedback.js';
import { toastNotifier } from './notifier.js';

const checked = (value) => (value ? 'checked' : '');

const formMarkup = (prefs) => html`
  <div class="auth-section-heading">
    <span class="auth-eyebrow">Preferences</span>
    <h2>Workspace preferences</h2>
    <p class="muted">Choose how CodeLeaf keeps you informed.</p>
  </div>
  <form class="auth-form" novalidate>
    <label class="auth-setting">
      <span><strong>Email notifications</strong><small class="muted">Receive account and workspace updates.</small></span>
      <input type="checkbox" name="emailNotifications" ${checked(prefs.emailNotifications)}/>
    </label>
    <label class="auth-setting">
      <span><strong>Assessment reminders</strong><small class="muted">Get reminders for assigned exams and meetings.</small></span>
      <input type="checkbox" name="assessmentReminders" ${checked(prefs.assessmentReminders)}/>
    </label>
    <label class="auth-setting">
      <span><strong>Profile visibility</strong><small class="muted">Control who can find your public profile.</small></span>
      <select class="select auth-setting-select" name="profileVisibility">
        <option value="members" ${prefs.profileVisibility !== 'public' ? 'selected' : ''}>CodeLeaf members</option>
        <option value="public" ${prefs.profileVisibility === 'public' ? 'selected' : ''}>Anyone with a profile link</option>
      </select>
    </label>
    <div class="auth-form-actions">
      <p class="auth-message" role="status" aria-live="polite"></p>
      <button class="btn btn-primary" type="submit">Save preferences</button>
    </div>
  </form>`;

/**
 * @param {HTMLElement} panel
 * @param {{account: import('../services/account-service.js').AccountService}} deps
 * @returns {() => void} cleanup
 */
export function mountPreferencesTab(panel, { account }) {
  const view = formPort(() => $('form', panel), () => $('.auth-message', panel));
  const presenter = new PreferencesPresenter({ account, view, notify: toastNotifier });
  render(panel, formMarkup(presenter.initial()));

  return on(panel, 'submit', 'form', (event) => {
    event.preventDefault();
    const { elements } = $('form', panel);
    presenter.save({
      emailNotifications: elements.emailNotifications.checked,
      assessmentReminders: elements.assessmentReminders.checked,
      profileVisibility: elements.profileVisibility.value,
    });
  });
}
