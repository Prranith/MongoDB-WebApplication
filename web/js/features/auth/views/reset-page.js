/**
 * /reset-password?token=…: choose a new password from the emailed link
 * (passive View of the ResetPasswordPresenter, MVP). On success every session
 * is signed out, so the presenter sends the person to sign in.
 */
import { $, html, on, raw, render } from '../../../core/dom.js';
import { ResetPasswordPresenter } from '../presenters/reset-presenter.js';
import { formPort } from './form-feedback.js';

const FORM = html`
  <form class="auth-form" novalidate>
    <div class="auth-heading">Your reset link is valid for a limited time</div>
    <label class="auth-field"><span class="auth-field-label">New password</span>
      <input class="input" name="newPassword" type="password" autocomplete="new-password" minlength="10" maxlength="1024"
             placeholder="At least 10 characters" required/>
      <span class="auth-field-error" data-error-for="newPassword"></span></label>
    <label class="auth-field"><span class="auth-field-label">Confirm new password</span>
      <input class="input" name="confirm" type="password" autocomplete="new-password" minlength="10" maxlength="1024"
             placeholder="Repeat your new password" required/>
      <span class="auth-field-error" data-error-for="confirm"></span></label>
    <div class="auth-actions">
      <button class="btn btn-primary" type="submit">Update password</button>
      <button class="btn btn-secondary" type="button" data-reset-action="signin">Back to sign in</button>
    </div>
    <p class="auth-message" role="status" aria-live="polite"></p>
  </form>`;

const INVALID_LINK = html`
  <p class="auth-message" data-kind="error">This reset link is missing or invalid.</p>
  <div class="auth-actions">
    <button class="btn btn-primary" type="button" data-reset-action="forgot">Email me a new link</button>
    <a class="btn btn-secondary" href="/">Go home</a>
  </div>`;

const pageMarkup = (hasToken) => html`
  <section class="auth-page">
    <div class="auth-card auth-page-card">
      <img class="auth-mark" src="/assets/branding/codeleaf-emblem.png" alt="" width="42" height="42"/>
      <h1 class="auth-title">Choose a new password</h1>
      <p class="auth-subtitle">Use a strong password you do not reuse elsewhere.</p>
      ${raw(hasToken ? FORM : INVALID_LINK)}
    </div>
  </section>`;

/**
 * @param {HTMLElement} host
 * @param {object} deps
 * @param {string} deps.token from the query string
 * @param {import('../services/authenticator.js').Authenticator} deps.authenticator
 * @param {(options: object) => void} deps.openDialog opens the auth dialog
 * @param {(path: string, options?: object) => void} deps.navigate
 * @returns {() => void} cleanup
 */
export function mountResetPage(host, { token, authenticator, openDialog, navigate }) {
  const view = formPort(() => $('.auth-form', host), () => $('.auth-message', host));
  const presenter = new ResetPasswordPresenter({ token, authenticator, view, navigate, openDialog });
  render(host, pageMarkup(presenter.hasToken));
  const form = $('.auth-form', host);

  const offs = [
    form ? on(host, 'submit', '.auth-form', (event) => {
      event.preventDefault();
      presenter.submit({ password: form.elements.newPassword.value, confirm: form.elements.confirm.value });
    }) : () => {},
    on(host, 'click', '[data-reset-action]', (_, button) => presenter.leave(button.dataset.resetAction)),
  ];
  form?.elements.newPassword.focus();
  return () => offs.forEach((off) => off());
}
