import test from 'node:test';
import assert from 'node:assert/strict';

import { EventBus } from '../../../core/events.js';
import { Store } from '../../../core/store.js';
import { Activity } from '../controller/activity.js';
import { EditorControls } from '../controller/editor-controls.js';
import { MediaControls } from '../controller/media-controls.js';
import { PeerSync } from '../controller/peer-sync.js';
import { ChatLog } from '../model/chat.js';
import { SELF } from '../model/layout.js';
import { endedMessage, forceLeaveMessage } from '../model/protocol.js';
import { RemoteMediaRegistry } from '../services/remote-media.js';

/** The call state the colleagues share (a subset of MeetingCall's). */
function callStore(state = {}) {
  return new Store({
    phase: 'live', peerId: 'me', name: 'Me', title: 'T', isHost: false, hostPeerId: '',
    mic: false, cam: false, screen: false, editorSharing: false, hand: false,
    participants: {}, pinned: null, panel: null, chatTarget: '', chatVersion: 0, unread: 0,
    mini: false, mediaVersion: 0, follow: { sharer: '', muted: false }, followVersion: 0, signalling: true, ...state,
  });
}

function recorder() {
  const log = [];
  const record = (name) => (...args) => { log.push([name, ...args]); };
  return { log, record };
}

function fakeTransport({ linked = () => false } = {}) {
  const { log, record } = recorder();
  return {
    log,
    send: record('send'), broadcast: record('broadcast'), connect: record('connect'), drop: record('drop'),
    startScreen: record('startScreen'), stopScreen: record('stopScreen'), isLinked: linked,
  };
}

function fakeNotify() {
  const { log, record } = recorder();
  return { log, message: record('message'), failure: (error, fallback) => log.push(['failure', error?.message, fallback]) };
}

function fakeActivity() {
  const { log, record } = recorder();
  return { log, system: record('system'), announce: record('announce'), ingest: record('ingest') };
}

const status = (peers, extra = {}) => ({ participants: peers.map((peerId) => ({ peerId, name: peerId.toUpperCase() })), ...extra });

// ── PeerSync ─────────────────────────────────────────────────────────────────

function peerHarness(state) {
  const store = callStore(state);
  const transport = fakeTransport();
  const notify = fakeNotify();
  const activity = fakeActivity();
  const editor = recorder();
  const signals = [];
  const remoteMedia = new RemoteMediaRegistry({
    levels: () => null,
    onChange: (patch) => store.set((s) => ({ mediaVersion: s.mediaVersion + 1, ...(typeof patch === 'function' ? patch(s) : patch) })),
  });
  const sync = new PeerSync({
    store, transport, remoteMedia, activity, notify,
    editor: { peerGone: editor.record('peerGone'), receive: editor.record('receive'), sendFullTo: editor.record('sendFullTo') },
    onHostSignal: (peerId, expected) => signals.push([peerId, expected]),
  });
  return { store, transport, notify, activity, editor: editor.log, signals, remoteMedia, sync };
}

test('PeerSync.applyStatus: join notices after the first roster, host change, left peers and the pinned reset', () => {
  const h = peerHarness();
  h.sync.applyStatus(status(['p1']));
  assert.deepEqual(Object.keys(h.store.get('participants')), ['p1']);
  assert.deepEqual(h.activity.log, [], 'the first roster announces nobody');
  h.store.set({ pinned: 'p1' });
  h.sync.applyStatus(status(['p1', 'p2'], { isHost: true, hostPeerId: 'me' }));
  assert.deepEqual(h.notify.log, [['message', 'You are now the meeting host', { kind: 'success' }]]);
  assert.deepEqual(h.activity.log, [['system', 'You are now the meeting host'], ['system', 'P2 joined']]);
  assert.equal(h.store.get('hostPeerId'), 'me');
  h.sync.applyStatus(status(['p2'], { isHost: true }));
  h.sync.applyStatus(status(['p2'], { isHost: true }));
  assert.deepEqual(h.activity.log.at(-1), ['system', 'P1 left']);
  assert.equal(h.store.get('pinned'), null);
  assert.deepEqual(Object.keys(h.store.get('participants')), ['p2']);
  h.store.set({ pinned: SELF });
  h.sync.applyStatus(status([], { isHost: true }));
  assert.equal(h.store.get('pinned'), SELF, 'pinning yourself survives any roster');
});

test('PeerSync.applyStatus dials missing links from the smaller id only', () => {
  const h = peerHarness({ peerId: 'm' });
  h.sync.applyStatus(status(['a', 'z']));
  assert.deepEqual(h.transport.log.filter(([kind]) => kind === 'connect'), [['connect', 'z']]);
});

test('PeerSync.forget drops the link, the remote media, the pin and the chat target', () => {
  const h = peerHarness({ pinned: 'p1', chatTarget: 'p1' });
  h.sync.applyStatus(status(['p1']));
  h.remoteMedia.setCamera('p1', {});
  h.remoteMedia.setScreen('p1', {});
  const version = h.store.get('mediaVersion');
  h.sync.forget('p1');
  assert.equal(h.remoteMedia.cameraOf('p1'), null);
  assert.equal(h.remoteMedia.hasScreen('p1'), false);
  assert.deepEqual([h.store.get('pinned'), h.store.get('chatTarget')], [null, '']);
  assert.equal(h.store.get('participants').p1, undefined);
  assert.equal(h.store.get('mediaVersion'), version + 1);
  assert.deepEqual(h.transport.log.at(-1), ['drop', 'p1']);
  assert.deepEqual(h.editor, [['peerGone', 'p1']]);
});

test('PeerSync wires mesh events to media, presence and trusted host signals', () => {
  const h = peerHarness({ pinned: 'p1', hostPeerId: 'host' });
  h.sync.applyStatus(status(['p1', 'host'], { hostPeerId: 'host' }));
  const mesh = new EventBus();
  const off = h.sync.wire(mesh);
  mesh.emit('link-open', { peerId: 'p1' });
  assert.equal(h.store.get('participants').p1.connected, true);
  assert.equal(h.transport.log.at(-1)[0], 'send');
  assert.deepEqual(h.editor.at(-1), ['sendFullTo', 'p1']);
  const screen = {};
  mesh.emit('screen', { peerId: 'p1', stream: screen });
  assert.equal(h.remoteMedia.screenOf('p1'), screen);
  assert.equal(h.store.get('pinned'), null, 'a new screen takes the stage');
  mesh.emit('link-closed', { peerId: 'p1' });
  assert.equal(h.remoteMedia.hasScreen('p1'), false);
  assert.equal(h.store.get('participants').p1.connected, false);
  mesh.emit('data', { peerId: 'p1', data: forceLeaveMessage() });
  mesh.emit('data', { peerId: 'host', data: endedMessage() });
  assert.deepEqual(h.signals, [['host', 'ended']], 'only the known host is trusted');
  mesh.emit('disconnected');
  assert.equal(h.store.get('signalling'), false);
  off();
  mesh.emit('reconnected');
  assert.equal(h.store.get('signalling'), false);
});

// ── Activity ─────────────────────────────────────────────────────────────────

function activityHarness({ post, state } = {}) {
  const store = callStore(state);
  const events = new EventBus();
  const bursts = [];
  events.on('reaction', (r) => bursts.push(r));
  const transport = fakeTransport();
  const notify = fakeNotify();
  let presences = 0;
  const activity = new Activity({
    store, chat: new ChatLog(), events, transport, notify,
    nameOf: (id) => store.get('participants')[id]?.name ?? 'a participant',
    room: { post: post ?? (async (type, payload) => ({ id: `e-${type}`, type, peerId: 'me', payload })) },
    presence: () => { presences += 1; },
  });
  return { store, bursts, transport, notify, activity, presences: () => presences };
}

const reaction = (id, extra = {}) => ({ id, type: 'reaction', peerId: 'p1', senderName: 'Ada', payload: { emoji: '🎉' }, ...extra });
const participant = (id, action, detail) => ({ id, type: 'participant', peerId: 'p1', senderName: 'Ada', payload: detail ? { action, detail } : { action } });

test('Activity.ingest shows each event once and history without bursts or toasts', () => {
  const h = activityHarness({ state: { participants: { p1: { peerId: 'p1', name: 'Ada', hand: false } } } });
  h.activity.ingest([reaction('r1'), reaction('r1'), { id: 'x1', type: 'unknown' }]);
  assert.deepEqual(h.bursts, [{ emoji: '🎉', name: 'Ada', mine: false }]);
  h.activity.ingest([participant('h1', 'hand-raised'), reaction('r2')], { history: true });
  assert.equal(h.bursts.length, 1);
  assert.equal(h.store.get('participants').p1.hand, false);
  assert.deepEqual(h.notify.log, []);
  h.activity.ingest([participant('h1', 'hand-raised'), reaction('r2')]);
  assert.equal(h.bursts.length, 1, 'history marked them seen');
});

test('Activity: a raised hand patches the roster, toasts and writes a notice', () => {
  const h = activityHarness({ state: { participants: { p1: { peerId: 'p1', name: 'Ada', hand: false } } } });
  h.activity.ingest([participant('h1', 'hand-raised')]);
  assert.equal(h.store.get('participants').p1.hand, true);
  assert.deepEqual(h.notify.log, [['message', 'Ada raised a hand ✋', { timeout: 3000 }]]);
  h.activity.ingest([participant('h2', 'hand-lowered'), participant('s1', 'screen-started'), participant('z1', 'constructor')]);
  assert.equal(h.store.get('participants').p1.hand, false);
  assert.equal(h.notify.log.length, 1);
  assert.equal(h.store.get('chatVersion'), 3);
});

test('Activity: removal notices read correctly', () => {
  const store = callStore({ participants: { p2: { peerId: 'p2', name: 'Bob' } } });
  const chat = new ChatLog();
  const activity = new Activity({
    store, chat, events: new EventBus(), transport: fakeTransport(), notify: fakeNotify(), presence: () => {},
    nameOf: (id) => store.get('participants')[id]?.name ?? 'a participant', room: { post: async () => ({}) },
  });
  activity.ingest([participant('a', 'removed', 'me'), participant('b', 'removed', 'p2'), participant('a', 'removed', 'me')]);
  assert.deepEqual(chat.entries.map((e) => e.text), ['You were removed by the host', 'Bob was removed by the host']);
});

test('Activity: chat counts unread only when it is new, live and the chat is closed', () => {
  const h = activityHarness({ state: { mini: true } });
  const msg = (id) => ({ id, type: 'chat', peerId: 'p1', senderName: 'Ada', payload: { text: 'hello' } });
  h.activity.ingest([msg('c0')], { history: true });
  h.activity.ingest([msg('c1'), msg('c1')]);
  assert.equal(h.store.get('unread'), 1);
  assert.deepEqual(h.notify.log, [['message', 'Ada: hello', { timeout: 3000 }]]);
});

test('Activity: sending chat relays it, and failures and invalid drafts are reported', async () => {
  const h = activityHarness({ post: async (type, payload) => ({ id: 'c1', type, peerId: 'me', senderName: 'Me', payload }) });
  assert.equal(await h.activity.sendChat('  ', ''), false);
  assert.equal(await h.activity.sendChat('x'.repeat(2001)), false);
  assert.equal(h.notify.log[0][0], 'message');
  assert.equal(await h.activity.sendChat('hi', 'p2'), true);
  assert.deepEqual(h.transport.log.at(-1)[0], 'send');
  assert.equal(h.transport.log.at(-1)[1], 'p2');
  const failing = activityHarness({ post: async () => { throw new Error('nope'); } });
  assert.equal(await failing.activity.sendChat('hi'), false);
  assert.deepEqual(failing.notify.log, [['failure', 'nope', 'Message not sent']]);
});

test('Activity: hand raising updates presence, toasts and announces; reactions burst at once', async () => {
  const h = activityHarness();
  await h.activity.setHand(true);
  assert.equal(h.store.get('hand'), true);
  assert.equal(h.presences(), 1);
  assert.deepEqual(h.notify.log, [['message', 'You raised your hand ✋', { kind: 'success', timeout: 2500 }]]);
  assert.equal(h.transport.log.at(-1)[0], 'broadcast');
  await h.activity.sendReaction('👍');
  assert.deepEqual(h.bursts, [{ emoji: '👍', name: 'You', mine: true }]);
});

// ── MediaControls ────────────────────────────────────────────────────────────

function fakeTrack() {
  const track = { stopped: false, listeners: {}, stop() { track.stopped = true; }, addEventListener(type, fn) { track.listeners[type] = fn; } };
  return track;
}

function mediaHarness({ media: overrides = {}, state } = {}) {
  const store = callStore(state);
  const transport = fakeTransport();
  const notify = fakeNotify();
  const activity = fakeActivity();
  const claims = [];
  let presences = 0;
  const track = fakeTrack();
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const media = { micOn: false, camOn: false, async setMic(on) { media.micOn = on; }, async setCamera(on) { media.camOn = on; }, captureScreen: async () => stream, ...overrides };
  const controls = new MediaControls({
    store, media, transport, notify, activity, arbiter: { claim: (kind) => claims.push(kind) }, presence: () => { presences += 1; },
  });
  return { store, transport, notify, activity, claims, controls, track, stream, presences: () => presences };
}

test('MediaControls: a refused microphone is reported, a working one is reflected', async () => {
  const refused = mediaHarness({ media: { setMic: async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); } } });
  await refused.controls.toggleMic();
  assert.equal(refused.notify.log.length, 1);
  assert.deepEqual(refused.notify.log[0][2], { kind: 'error', timeout: 7000 });
  assert.equal(refused.presences(), 0);
  const ok = mediaHarness();
  await ok.controls.toggleMic();
  await ok.controls.toggleCamera();
  assert.deepEqual([ok.store.get('mic'), ok.store.get('cam'), ok.store.get('mediaVersion')], [true, true, 1]);
  assert.equal(ok.presences(), 2);
});

test('MediaControls: presenting claims the stage, and stopping releases the capture', async () => {
  const h = mediaHarness({ state: { pinned: 'p1' } });
  await h.controls.toggleScreen();
  assert.deepEqual(h.claims, ['screen']);
  assert.equal(h.controls.localScreen, h.stream);
  assert.deepEqual([h.store.get('screen'), h.store.get('pinned')], [true, null]);
  assert.deepEqual(h.transport.log, [['startScreen', h.stream]]);
  assert.deepEqual(h.activity.log, [['system', 'You started presenting'], ['announce', 'screen-started']]);
  h.track.listeners.ended();
  assert.equal(h.track.stopped, true);
  assert.equal(h.controls.localScreen, null);
  assert.equal(h.store.get('screen'), false);
  assert.deepEqual(h.transport.log.at(-1), ['stopScreen']);
  assert.deepEqual(h.activity.log.slice(-2), [['system', 'You stopped presenting'], ['announce', 'screen-stopped']]);
  h.controls.stopScreen();
  assert.equal(h.activity.log.length, 4, 'stopping twice is a no-op');
});

test('MediaControls: nothing happens outside a live call, and a capture finishing late is discarded', async () => {
  const idle = mediaHarness({ state: { phase: 'joining' } });
  await idle.controls.toggleMic();
  assert.equal(idle.store.get('mic'), false);
  let release;
  const late = mediaHarness();
  const track = fakeTrack();
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const lateControls = new MediaControls({
    store: late.store, transport: late.transport, notify: late.notify, activity: late.activity, presence: () => {},
    arbiter: { claim: (kind) => late.claims.push(kind) },
    media: { captureScreen: () => new Promise((resolve) => { release = () => resolve(stream); }) },
  });
  const pending = lateControls.toggleScreen();
  late.store.set({ phase: 'ended' });
  release();
  await pending;
  assert.equal(track.stopped, true);
  assert.deepEqual(late.claims, []);
});

// ── EditorControls ───────────────────────────────────────────────────────────

function editorHarness({ path = '/meetings/1', session = { snapshot: () => null, subscribe: () => () => {} }, state } = {}) {
  const store = callStore(state);
  const transport = fakeTransport();
  const notify = fakeNotify();
  const activity = fakeActivity();
  const claims = [];
  const went = [];
  let presences = 0;
  const controls = new EditorControls({
    store, transport, notify, activity, nameOf: (id) => id.toUpperCase(),
    arbiter: { claim: (kind) => claims.push(kind) },
    workspaceSession: () => session,
    navigation: { currentPath: () => path, go: (to) => went.push(to) },
    presence: () => { presences += 1; },
  });
  return { store, transport, notify, activity, claims, went, controls, presences: () => presences };
}

test('EditorControls: starting a share claims the stage and opens the workspace when elsewhere', () => {
  const h = editorHarness();
  assert.equal(h.controls.available, true);
  h.controls.toggleShare();
  assert.deepEqual(h.claims, ['editor']);
  assert.deepEqual([h.store.get('editorSharing'), h.store.get('mini')], [true, true]);
  assert.deepEqual(h.went, ['/workspace']);
  assert.deepEqual(h.notify.log, [['message', 'Sharing your editor. Open a file in the workspace to show it.', { kind: 'success' }]]);
  assert.deepEqual(h.activity.log, [['system', 'You started sharing your editor']]);
  assert.equal(h.transport.log[0][0], 'broadcast');
  h.controls.toggleShare();
  assert.equal(h.store.get('editorSharing'), false);
  assert.deepEqual(h.activity.log.at(-1), ['system', 'You stopped sharing your editor']);
  assert.equal(h.presences(), 2);
});

test('EditorControls: no navigation from the workspace, no share without the extension or a live call', () => {
  const inWorkspace = editorHarness({ path: '/workspace/abc' });
  inWorkspace.controls.startShare();
  assert.deepEqual(inWorkspace.went, []);
  inWorkspace.controls.stopShare({ quiet: true });
  assert.deepEqual(inWorkspace.activity.log, [['system', 'You started sharing your editor']]);
  const missing = editorHarness({ session: null });
  assert.equal(missing.controls.available, false);
  missing.controls.startShare();
  assert.equal(missing.store.get('editorSharing'), false);
  const ended = editorHarness({ state: { phase: 'ended' } });
  ended.controls.startShare();
  assert.deepEqual(ended.claims, []);
});

test('EditorControls: following and unfollowing a sharer', () => {
  const h = editorHarness({ state: { participants: { p1: { peerId: 'p1', name: 'Ada', editor: false } } } });
  h.controls.receive('p1', { t: 'editor', op: 'start' });
  assert.deepEqual(h.store.get('follow'), { sharer: 'p1', muted: false });
  assert.equal(h.store.get('participants').p1.editor, true);
  assert.deepEqual(h.notify.log, [['message', 'P1 is sharing their editor', { timeout: 3000 }]]);
  h.controls.unfollow();
  assert.equal(h.store.get('follow').muted, true);
  h.controls.follow();
  assert.equal(h.store.get('follow').muted, false);
  assert.deepEqual(h.transport.log.at(-1)[1], 'p1');
  h.controls.peerGone('p1');
  assert.deepEqual(h.store.get('follow'), { sharer: '', muted: false });
  assert.deepEqual(h.activity.log.at(-1), ['system', 'P1 stopped sharing their editor']);
});
