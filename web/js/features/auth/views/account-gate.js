/** Shown at /account to signed-out visitors while the sign-in dialog is open. */
import { html, on, render } from '../../../core/dom.js';

/**
 * @param {HTMLElement} host
 * @param {{requestSignIn: () => void}} deps
 * @returns {() => void} cleanup
 */
export function renderAccountGate(host, { requestSignIn }) {
  render(host, html`
    <section class="auth-page">
      <div class="auth-card auth-page-card">
        <img class="auth-mark" src="/assets/branding/codeleaf-emblem.png" alt="" width="42" height="42"/>
        <h1 class="auth-title">Sign in to view your account</h1>
        <p class="auth-subtitle">Your profile, preferences and security settings live here.</p>
        <div class="auth-actions">
          <button class="btn btn-primary" type="button" data-gate-action="signin">Sign in</button>
          <a class="btn btn-secondary" href="/">Go home</a>
        </div>
      </div>
    </section>`);
  return on(host, 'click', '[data-gate-action="signin"]', requestSignIn);
}
