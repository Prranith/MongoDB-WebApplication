/** The administrator sign-in form. */
import { $ } from '../../../js/core/dom.js';
import { h, mount } from '../ui.js';

/**
 * Render the sign-in form into `host`.
 * @param {HTMLElement} host
 * @param {object} deps
 * @param {import('../api.js').AdminApi} deps.api
 * @param {(session: object) => void} deps.onSignedIn
 * @param {string} [deps.message] shown above the form (e.g. "Your session expired")
 * @returns {() => void} unmount
 */
export function renderLogin(host, { api, onSignedIn, message = '' }) {
  mount(host, h`
    <form class="login-card card" autocomplete="on" novalidate>
      <div class="brand"><img src="/assets/branding/codeleaf-emblem.png" alt=""/><span>CodeLeaf <b>Admin</b></span></div>
      <div>
        <h1 class="login-title">Administrator sign in</h1>
        <p class="muted">Restricted console. Credentials are verified on the server.</p>
      </div>
      ${message ? h`<p class="notice">${message}</p>` : ''}
      <label class="field"><span class="field-label">Email</span>
        <input class="input" name="email" type="email" autocomplete="username" required maxlength="254"/></label>
      <label class="field"><span class="field-label">Password</span>
        <input class="input" name="password" type="password" autocomplete="current-password" required maxlength="1024"/></label>
      <button class="btn btn-primary btn-block" type="submit">Sign in</button>
      <p class="field-error" role="alert" data-error></p>
    </form>`);
  const form = $('form', host);
  const error = $('[data-error]', host);
  const submit = $('button[type=submit]', host);

  const onSubmit = async (event) => {
    event.preventDefault();
    error.textContent = '';
    const email = form.email.value.trim();
    const password = form.password.value;
    if (!email || !password) {
      error.textContent = 'Enter your email and password.';
      return;
    }
    submit.disabled = true;
    submit.textContent = 'Signing in\u2026';
    try {
      const session = await api.signIn(email, password);
      form.password.value = '';
      onSignedIn(session);
    } catch (failure) {
      error.textContent = describe(failure);
      form.password.select();
    } finally {
      if (submit.isConnected) {
        submit.disabled = false;
        submit.textContent = 'Sign in';
      }
    }
  };
  form.addEventListener('submit', onSubmit);
  (form.email.value ? form.password : form.email).focus();
  return () => form.removeEventListener('submit', onSubmit);
}

function describe(error) {
  if (error?.status === 429) {
    const wait = Math.ceil(Number(error.details?.retryAfter ?? error.details?.retry_after ?? 0));
    return wait > 0 ? `Too many attempts. Try again in ${wait}s.` : 'Too many attempts. Wait a moment and try again.';
  }
  return error?.message || 'Sign-in failed.';
}
