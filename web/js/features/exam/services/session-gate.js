/**
 * Sign-in gating for exam pages. Pages wait for the session to be restored,
 * then either continue with the user or show a sign-in card and ask the auth
 * feature to open its dialog; signing in (by any route) continues the page.
 */
import { html, on, render } from '../../../core/dom.js';
import { APP_EVENTS } from '../../../contracts/events.js';

/**
 * Resolve once the session store reports ready.
 * @param {import('../../../core/store.js').Store} session
 * @returns {Promise<void>}
 */
export function whenSessionReady(session) {
  if (session.get('ready')) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = session.watch('ready', (state) => {
      if (!state.ready) return;
      stop();
      resolve();
    });
  });
}

/**
 * Run `proceed(user)` when a user is signed in, rendering a sign-in card into
 * `host` meanwhile.
 * @param {object} ctx  AppContext
 * @param {HTMLElement} host
 * @param {{reason: string, title?: string, proceed: (user: object) => void|(() => void)}} options
 * @returns {() => void} cleanup (also runs the cleanup `proceed` returned)
 */
export function gateUser(ctx, host, { reason, title = 'Sign in to continue', proceed }) {
  let disposed = false;
  let inner = null;
  let stopWatch = () => {};
  let offClick = () => {};

  const go = (user) => {
    if (disposed || inner) return;
    stopWatch();
    offClick();
    const result = proceed(user);
    inner = typeof result === 'function' ? result : () => {};
  };
  const ask = () => ctx.events.emit(APP_EVENTS.AUTH_REQUIRED, { reason, then: () => {
    const user = ctx.session.get('user');
    if (user) go(user);
  } });

  whenSessionReady(ctx.session).then(() => {
    if (disposed) return;
    const user = ctx.session.get('user');
    if (user) return go(user);
    render(host, html`
      <section class="exam-page exam-gate">
        <div class="card exam-gate-card">
          <h1 class="exam-gate-title">${title}</h1>
          <p class="muted">${reason}</p>
          <button class="btn btn-primary" data-exam-action="sign-in">Sign in</button>
        </div>
      </section>`);
    offClick = on(host, 'click', '[data-exam-action="sign-in"]', ask);
    stopWatch = ctx.session.watch('user', (state) => { if (state.user) go(state.user); });
    ask();
  });

  return () => {
    disposed = true;
    stopWatch();
    offClick();
    inner?.();
  };
}
