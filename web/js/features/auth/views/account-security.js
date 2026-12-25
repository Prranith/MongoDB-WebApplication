/**
 * Account tab: verification status, change password, delete account.
 * Passive View of the SecurityPresenter (MVP).
 */
import { $, html, on, raw, render } from '../../../core/dom.js';
import { confirmDialog } from '../../../ui/dialog.js';
import { SecurityPresenter } from '../presenters/security-presenter.js';
import { formPort } from './form-feedback.js';
import { toastNotifier } from './notifier.js';

const passwordField = (name, label, autocomplete) => raw(html`
  <label class="auth-field"><span class="auth-field-label">${label}</span>
    <input class="input" name="${name}" type="password" autocomplete="${autocomplete}" maxlength="1024" required/>
    <span class="auth-field-error" data-error-for="${name}"></span></label>`);

const tabMarkup = (user) => html`
  <div class="auth-section-heading">
    <span class="auth-eyebrow">Security</span>
    <h2>Account security</h2>
    <p class="muted">Manage your password and verification status.</p>
  </div>
  <div class="auth-security-status ${user.emailVerified ? 'is-verified' : ''}">
    <i aria-hidden="true"></i>
    <div><strong>${user.emailVerified ? 'Email verified' : 'Email not verified'}</strong>
      <small class="muted">${user.email} ${user.emailVerified ? 'is verified for this account.' : 'has not been verified yet.'}</small></div>
  </div>
  <form class="auth-form auth-password-form" novalidate>
    <h3 class="auth-subheading">Change password</h3>
    ${passwordField('currentPassword', 'Current password', 'current-password')}
    ${passwordField('newPassword', 'New password', 'new-password')}
    ${passwordField('confirm', 'Confirm new password', 'new-password')}
    <div class="auth-form-actions">
      <p class="auth-message" role="status" aria-live="polite"></p>
      <button class="btn btn-primary" type="submit">Change password</button>
    </div>
  </form>
  <div class="auth-danger">
    <div><strong>Delete account</strong>
      <p class="muted">This permanently removes your profile and sign-in data. It cannot be undone.</p></div>
    <button class="btn btn-danger" type="button" data-security-action="delete">Delete account</button>
  </div>`;

/** The view port for the SecurityPresenter. */
function securityView(panel) {
  const form = () => $('.auth-password-form', panel);
  const status = () => $('.auth-message', form());
  const deleteButton = $('[data-security-action="delete"]', panel);
  return {
    ...formPort(form, status),
    passwordChanged(message) {
      form().reset();
      this.status(message, 'success');
    },
    confirmDelete: () => confirmDialog('Delete your CodeLeaf account permanently?',
      'Your profile and sign-in data will be removed. This cannot be undone.',
      { confirmLabel: 'Delete account', danger: true }),
    deleting(busy) {
      deleteButton.disabled = busy;
      deleteButton.textContent = busy ? 'Deleting…' : 'Delete account';
    },
    get isConnected() { return deleteButton.isConnected; },
  };
}

/**
 * @param {HTMLElement} panel
 * @param {{account: import('../services/account-service.js').AccountService, navigate: Function}} deps
 * @returns {() => void} cleanup
 */
export function mountSecurityTab(panel, { account, navigate }) {
  render(panel, tabMarkup(account.user));
  const presenter = new SecurityPresenter({ account, view: securityView(panel), notify: toastNotifier, navigate });

  const offs = [
    on(panel, 'submit', '.auth-password-form', (event, form) => {
      event.preventDefault();
      const { elements } = form;
      presenter.changePassword({
        currentPassword: elements.currentPassword.value,
        newPassword: elements.newPassword.value,
        confirm: elements.confirm.value,
      });
    }),
    on(panel, 'click', '[data-security-action="delete"]', () => presenter.deleteAccount()),
  ];
  return () => offs.forEach((off) => off());
}
