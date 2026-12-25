/**
 * Boot the admin console: check the admin session, then show either the
 * sign-in form or the console. A 401 from any call returns to sign-in.
 */
import { $ } from '../../js/core/dom.js';
import { toast, toastError } from '../../js/ui/toast.js';
import { AdminApi, canOperate } from './api.js';
import { Drawer } from './drawer.js';
import { parsePath, pathFor } from './routes.js';
import { Shell } from './shell.js';
import { DETAILS, VIEWS } from './views/index.js';
import { renderLogin } from './views/login.js';

const state = { shell: null, unmountLogin: null };

const api = new AdminApi({
  onUnauthorized: (error) => {
    if (state.shell) showLogin(error.message || 'Your session ended. Sign in again.');
  },
});

const drawer = new Drawer($('#drawer'), {
  onClose: () => {
    // Closing a deep-linked record returns the URL to its section.
    const { section, record } = parsePath(location.pathname);
    if (record) history.replaceState(null, '', pathFor(section));
  },
});

function hideBoot() {
  $('#boot')?.remove();
}

function showLogin(message = '') {
  state.shell?.destroy();
  state.shell = null;
  hideBoot();
  $('#console').hidden = true;
  const host = $('#login');
  host.hidden = false;
  state.unmountLogin?.();
  state.unmountLogin = renderLogin(host, { api, onSignedIn: showConsole, message });
}

function showConsole(session) {
  state.unmountLogin?.();
  state.unmountLogin = null;
  hideBoot();
  $('#login').hidden = true;
  $('#login').innerHTML = '';
  $('#console').hidden = false;
  state.shell?.destroy();
  state.shell = new Shell({
    api, drawer, views: VIEWS, details: DETAILS,
    admin: { email: session.admin.email, role: session.admin.role, canOperate: canOperate(session) },
    onSignOut: signOut,
  });
  state.shell.route();
}

async function signOut() {
  try {
    await api.signOut();
    toast('Signed out', { kind: 'success' });
  } catch (error) {
    if (error?.status !== 401) toastError(error);
  }
  showLogin();
}

async function boot() {
  try {
    showConsole(await api.session());
  } catch (error) {
    if (error?.status === 401) showLogin();
    else showLogin(error?.message || 'The console could not reach the server.');
  }
}

boot();
