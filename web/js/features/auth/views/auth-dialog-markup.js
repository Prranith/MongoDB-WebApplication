/** Markup for each step of the sign-in dialog. */
import { html, raw } from '../../../core/dom.js';
import { MODES } from '../model/auth-modes.js';

export { MODES };

/** A labelled input with an error slot (a nestable fragment). */
const field = (label, control, name) => raw(html`
  <label class="auth-field">
    <span class="auth-field-label">${label}</span>
    ${control}
    <span class="auth-field-error" data-error-for="${name}"></span>
  </label>`);

const emailField = (draft) => field('Email', raw(html`<input class="input" name="email" type="email" autocomplete="email"
    placeholder="you@example.com" maxlength="254" value="${draft.email}" required/>`), 'email');
const passwordField = (draft, autocomplete) => field('Password', raw(html`<input class="input" name="password" type="password"
    autocomplete="${autocomplete}" placeholder="At least 10 characters" maxlength="1024" value="${draft.password}" required/>`), 'password');

/** Mode -> the form fields it asks for (a new mode is one entry). */
const FIELDS = Object.freeze({
  signup: (draft) => raw(html`
        ${field('Name', raw(html`<input class="input" name="name" autocomplete="name" placeholder="Your name"
          maxlength="100" value="${draft.name}" required/>`), 'name')}
        <div class="auth-field">
          <label class="auth-field-label" for="auth-college">College / University</label>
          <div class="auth-college" data-college-slot></div>
          <span class="auth-field-error" data-error-for="college"></span>
        </div>
        ${emailField(draft)}${passwordField(draft, 'new-password')}`),
  verify: () => field('Verification code', raw(html`<input class="input auth-code" name="code" inputmode="numeric"
        autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" placeholder="6-digit code" required/>`), 'code'),
  forgot: (draft) => emailField(draft),
  signin: (draft) => raw(html`${emailField(draft)}${passwordField(draft, 'current-password')}
        <div class="auth-forgot-wrap"><button class="auth-link" type="button" data-auth-action="mode:forgot">Forgot password?</button></div>`),
});

function fieldsFor(mode, draft) {
  return (Object.hasOwn(FIELDS, mode) ? FIELDS[mode] : FIELDS.signin)(draft);
}

/**
 * The dialog card for a mode.
 * @param {keyof MODES} mode
 * @param {{name: string, email: string, password: string}} draft values kept across steps
 * @param {string} notice why sign-in was asked for, or a confirmation to show
 */
export function cardMarkup(mode, draft, notice) {
  const copy = MODES[mode];
  return html`
    <button class="auth-close" type="button" data-auth-action="close" aria-label="Close">×</button>
    <img class="auth-mark" src="/assets/branding/codeleaf-emblem.png" alt="" width="42" height="42"/>
    <h2 class="auth-title" id="auth-title">${copy.title}</h2>
    <p class="auth-subtitle">${copy.subtitle}</p>
    ${notice ? raw(html`<p class="auth-notice">${notice}</p>`) : ''}
    <form class="auth-form" novalidate>
      <div class="auth-heading">${copy.heading(draft)}</div>
      ${fieldsFor(mode, draft)}
      <div class="auth-actions">
        <button class="btn btn-primary auth-submit" type="submit" data-rate-limited>${copy.submit}</button>
        <button class="btn btn-secondary" type="button" data-auth-action="${copy.secondary.action}">${copy.secondary.label}</button>
      </div>
      ${mode === 'verify' ? raw(`
        <div class="auth-forgot-wrap"><button class="auth-link" type="button" data-auth-action="mode:signup">Use a different email</button></div>`) : ''}
      <p class="auth-message" role="status" aria-live="polite"></p>
    </form>`;
}
