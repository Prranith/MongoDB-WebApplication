/**
 * Auth feature: restores the session into ctx.session, owns the sign-in /
 * sign-up dialog (opened on "auth:required" and from the header), the
 * /reset-password page and the /account page.
 *
 * Events handled: "auth:required" {reason?, then?}, "auth:signout",
 * "http:unauthorized". Events emitted: "auth:changed" {user},
 * "auth:account-created" {user} (after a new account is verified).
 */
import { defineFeature } from '../../core/features.js';
import { browserUi } from '../../ui/browser-ui.js';
import { AccountService } from './services/account-service.js';
import { Authenticator } from './services/authenticator.js';
import { collegeLoader } from './services/college-directory.js';
import { PeopleDirectory } from './services/people-directory.js';
import { SessionController } from './session.js';
import { renderAccountGate } from './views/account-gate.js';
import { mountAccountPage } from './views/account-page.js';
import { AuthDialog } from './views/auth-dialog.js';
import { mountResetPage } from './views/reset-page.js';
import { APP_EVENTS } from '../../contracts/events.js';

/** A reason worth showing: a sentence from the caller ("Sign in to run code."), not a code word. */
const noticeFor = (reason) => (typeof reason === 'string' && /\s/.test(reason.trim()) ? reason.trim() : '');

/**
 * Links from the old app: "/?reset=<token>" became /reset-password?token=,
 * and "?auth=error" (failed sign-in redirect) opens the dialog.
 * Runs before the router starts, so the rewritten URL is the one resolved.
 */
function handleLegacyLinks(openDialog, whenReady) {
  const params = new URLSearchParams(location.search);
  const token = params.get('reset');
  if (token) history.replaceState(history.state, '', `/reset-password?token=${encodeURIComponent(token)}`);
  if (params.get('auth') === 'error') {
    params.delete('auth');
    const rest = params.toString();
    history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : ''));
    whenReady().then(() => openDialog({ mode: 'signin' }));
  }
}

/** Session-related app events: sign-in requests, sign-out, expired sessions. */
function listen(ctx, { session, openDialog }) {
  ctx.events.on(APP_EVENTS.AUTH_REQUIRED, async ({ reason, then } = {}) => {
    await session.whenReady();
    if (session.user) {
      if (typeof then === 'function') then();
      return;
    }
    openDialog({ mode: 'signin', then, notice: noticeFor(reason) });
  });

  ctx.events.on(APP_EVENTS.AUTH_SIGNOUT, async () => {
    if (!session.user) return;
    await session.signOut();
    (ctx.ui ?? browserUi).toast('You are signed out.', { kind: 'info' });
  });

  // Any 401 means the session is gone: forget the user, but do not re-check
  // or prompt here (that could loop); the next protected action asks.
  ctx.events.on(APP_EVENTS.HTTP_UNAUTHORIZED, () => {
    if (session.user) session.cleared();
  });
}

/** /account (or a sign-in gate) and /reset-password. */
function addRoutes(ctx, { session, account, people, authenticator, loadColleges, openDialog, navigate }) {
  ctx.router.add('/account', ({ query }) => ctx.view.mount(async (host, { signal }) => {
    await session.whenReady();
    if (signal.aborted) return undefined; // a newer view replaced this one while waiting
    if (session.user) {
      return mountAccountPage(host, { account, people, store: ctx.session, loadColleges, navigate, initialTab: query.tab });
    }
    const requestSignIn = () => ctx.events.emit(APP_EVENTS.AUTH_REQUIRED, { reason: 'Sign in to view your account.' });
    const offGate = renderAccountGate(host, { requestSignIn });
    const offWatch = ctx.session.watch('user', (state) => { if (state.user) navigate(location.pathname + location.search, { replace: true }); });
    requestSignIn();
    return () => { offGate(); offWatch(); };
  }, { layout: 'app', name: 'account' }), { title: 'Account' });

  ctx.router.add('/reset-password', ({ query }) => ctx.view.mount((host) => mountResetPage(host, {
    token: query.token ?? '',
    authenticator,
    openDialog,
    navigate,
  }), { layout: 'app', name: 'reset-password' }), { title: 'Reset password' });
}

export default defineFeature({
  name: 'auth',
  requires: ['identity'],
  styles: [new URL('./auth.css', import.meta.url).pathname],

  setup(ctx) {
    // Composition root of the feature: the views get services, never the HTTP client.
    const session = new SessionController({ store: ctx.session, auth: ctx.api.auth, events: ctx.events });
    const authenticator = new Authenticator({ auth: ctx.api.auth, session });
    const account = new AccountService({ users: ctx.api.users, auth: ctx.api.auth, session });
    const people = new PeopleDirectory(ctx.api.users);
    const loadColleges = collegeLoader(ctx.api.users);
    const dialog = new AuthDialog({ authenticator, loadColleges });
    const openDialog = (options) => dialog.open(options);
    const navigate = (path, options) => ctx.router.navigate(path, options);

    handleLegacyLinks(openDialog, () => session.whenReady());
    session.load();
    listen(ctx, { session, openDialog });
    addRoutes(ctx, { session, account, people, authenticator, loadColleges, openDialog, navigate });
  },
});
