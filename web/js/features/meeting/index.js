/**
 * Meeting feature: video calls with screen and editor sharing (PeerJS WebRTC
 * mesh) over the meeting service (/api/v1/meetings).
 *
 * Pages (ctx.view): /meetings (lobby), /meetings/new, /meetings/join and
 * /meetings/:id (join / reopen). The call itself renders in the persistent
 * dock (ctx.dock), so it keeps running while the person uses the rest of the
 * app; leaving or ending releases camera, microphone, screen and peers.
 */
import { EXTENSION_POINTS } from '../../contracts/extensions.js';
import { defineFeature } from '../../core/features.js';
import { MeetingCall } from './controller/meeting-call.js';
import { MeetingService } from './controller/meeting-service.js';
import { createCallInfrastructure } from './services/call-infrastructure.js';
import { CallStorage } from './services/call-storage.js';
import { MeetingDirectory } from './services/meeting-directory.js';
import { renderCreateView } from './views/create-view.js';
import { createDockActions } from './views/dock-actions.js';
import { DockView } from './views/dock-view.js';
import { renderJoinView } from './views/join-view.js';
import { renderLobbyView } from './views/lobby-view.js';
import { renderRoomView } from './views/room-view.js';
import { createNotifier, toastNotifier } from './views/notifier.js';
import { APP_EVENTS } from '../../contracts/events.js';

const SESSION_WAIT_MS = 5000;

/** Resolve once the auth feature has restored the session (or after a timeout). */
function sessionReady(session) {
  if (session.get('ready')) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, SESSION_WAIT_MS);
    const off = session.watch(['ready', 'user'], (state) => { if (state.ready || state.user) done(); });
    function done() { clearTimeout(timer); off(); resolve(); }
  });
}

/**
 * Wire the call holder: one storage, the browser ports and the factories for
 * calls (over the infrastructure Abstract Factory) and docks.
 * @param {import('../../core/context.js').AppContext} ctx
 * @param {{storage: CallStorage, navigation: {currentPath: () => string, go: (path: string) => void}}} ports
 */
function createMeetingService(ctx, { storage, navigation }) {
  const callDeps = {
    infra: createCallInfrastructure(ctx.api.meetings),
    storage,
    notify: ctx.ui ? createNotifier(ctx.ui) : toastNotifier,
    navigation,
    screenMode: { exit: () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } },
    workspaceSession: () => ctx.extensions.get(EXTENSION_POINTS.WORKSPACE_SESSION),
  };
  return new MeetingService({
    storage,
    navigation,
    createCall: (options) => new MeetingCall(callDeps, options),
    createDock: (call, { onDismiss }) => new DockView(ctx.dock, call.readModel, createDockActions(call), { onDismiss }),
  });
}

export default defineFeature({
  name: 'meeting',
  requires: ['meeting'],
  styles: [new URL('./meeting.css', import.meta.url).pathname],

  setup(ctx) {
    // Composition root of the feature: pages get the call holder, the room gateway and small ports, not ctx.
    const storage = new CallStorage();
    const navigation = { currentPath: () => location.pathname, go: (path) => ctx.router.navigate(path) };
    const service = createMeetingService(ctx, { storage, navigation });
    const pages = {
      calls: service,
      rooms: new MeetingDirectory(ctx.api.meetings),
      session: ctx.session,
      requireSignIn: (reason, then) => ctx.events.emit(APP_EVENTS.AUTH_REQUIRED, { reason, then }),
      navigate: navigation.go,
      drafts: storage.drafts,
      lastRoom: () => storage.lastRoom(),
    };
    const page = (name, render) => (route) => ctx.view.mount((host) => render(host, route), { layout: 'app', name });

    ctx.router
      .add('/meetings', page('meetings', (host) => renderLobbyView(host, service)), { title: 'Meetings' })
      .add('/meetings/new', page('meeting-create', (host) => renderCreateView(host, pages)), { title: 'Create meeting' })
      .add('/meetings/join', page('meeting-join', (host, { query }) => renderJoinView(host, pages, query)), { title: 'Join meeting' })
      .add('/meetings/:roomId', page('meeting-room', (host, { params }) => renderRoomView(host, pages, params.roomId)), { title: 'Meeting' })
      .redirect('/meeting', '/meetings')
      .redirect('/createMeet', '/meetings/new')
      .redirect('/joinmeet', '/meetings/join')
      .redirect('/meeting/:roomId', '/meetings/:roomId')
      .redirect('/meeting/:roomId/:peerId', '/meetings/:roomId')
      .redirect('/meetings/:roomId/:peerId', '/meetings/:roomId');

    ctx.extensions.get(EXTENSION_POINTS.SHELL_NAV)?.add({ id: 'meetings', label: 'Meetings', href: '/meetings', order: 30 });

    ctx.events.on(APP_EVENTS.ROUTE_CHANGED, ({ path }) => service.onRoute(path));
    window.addEventListener('pagehide', () => service.unload());
    window.addEventListener('pageshow', (event) => { if (event.persisted) service.revived(); });
    ctx.events.on(APP_EVENTS.AUTH_CHANGED, ({ user } = {}) => { if (!user) service.current?.leave(); });
    ctx.events.once(APP_EVENTS.APP_READY, () => {
      sessionReady(ctx.session).then(() => { if (ctx.session.get('user')) service.resume(); });
    });
  },
});
