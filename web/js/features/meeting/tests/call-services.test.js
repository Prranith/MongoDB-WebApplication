import test from 'node:test';
import assert from 'node:assert/strict';

import { createCallReadModel } from '../controller/call-read-model.js';
import { createLocalDevices, createPeerTransport, createRoomGateway } from '../controller/call-context.js';
import { PresentationArbiter } from '../controller/presentation-arbiter.js';
import { Store } from '../../../core/store.js';
import { EventBus } from '../../../core/events.js';
import { createCallInfrastructure } from '../services/call-infrastructure.js';
import { CallStorage, RESUME_MAX_AGE_MS } from '../services/call-storage.js';
import { RemoteMediaRegistry } from '../services/remote-media.js';
import { RoomSession } from '../services/room-session.js';
import { bannersMarkup } from '../views/share-banners.js';

/** An in-memory LocalStore double. */
function memoryStore() {
  const data = new Map();
  return {
    data,
    get: (key, fallback = null) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    set: (key, value) => { data.set(key, structuredClone(value)); return true; },
    remove: (key) => { data.delete(key); },
  };
}

function fakeLevels() {
  const log = [];
  return { log, watch: (id) => log.push(['watch', id]), unwatch: (id) => log.push(['unwatch', id]) };
}

// ── RemoteMediaRegistry ──────────────────────────────────────────────────────

test('RemoteMediaRegistry tracks cameras with talking levels and reports each change once', () => {
  const levels = fakeLevels();
  const changes = [];
  const remote = new RemoteMediaRegistry({ levels: () => levels, onChange: (patch) => changes.push(patch) });
  const cam = { id: 'cam' };
  remote.setCamera('p1', cam);
  assert.equal(remote.cameraOf('p1'), cam);
  assert.equal(remote.cameraOf('p2'), null);
  assert.deepEqual([...remote.cameras().keys()], ['p1']);
  remote.setCamera('p1', null);
  assert.equal(remote.cameraOf('p1'), null);
  assert.deepEqual(levels.log, [['watch', 'p1'], ['unwatch', 'p1']]);
  assert.equal(changes.length, 2);
});

test('RemoteMediaRegistry keeps screens apart and passes the caller patch through', () => {
  const changes = [];
  const remote = new RemoteMediaRegistry({ levels: () => null, onChange: (patch) => changes.push(patch) });
  const screen = { id: 'screen' };
  remote.setScreen('p1', screen, { pinned: null });
  assert.equal(remote.hasScreen('p1'), true);
  assert.equal(remote.screenOf('p1'), screen);
  remote.setScreen('p1', null);
  assert.equal(remote.hasScreen('p1'), false);
  assert.deepEqual(changes, [{ pinned: null }, undefined]);
});

test('RemoteMediaRegistry drop and clear forget streams and unwatch levels', () => {
  const levels = fakeLevels();
  let current = levels;
  const changes = [];
  const remote = new RemoteMediaRegistry({ levels: () => current, onChange: (patch) => changes.push(patch) });
  remote.setCamera('p1', {});
  remote.setScreen('p1', {});
  remote.setCamera('p2', {});
  const patch = () => ({ x: 1 });
  remote.drop('p1', patch);
  assert.equal(remote.cameraOf('p1'), null);
  assert.equal(remote.hasScreen('p1'), false);
  assert.deepEqual(levels.log.at(-1), ['unwatch', 'p1']);
  assert.equal(changes.at(-1), patch);
  remote.clear();
  assert.deepEqual(levels.log.at(-1), ['unwatch', 'p2']);
  remote.setCamera('p3', {});
  current = null; // levels already disposed by the call
  remote.clear({ screen: false });
  assert.equal(remote.cameras().size, 0);
  assert.deepEqual(changes.at(-1), { screen: false });
  assert.equal(changes.length, 7);
});

// ── PresentationArbiter ──────────────────────────────────────────────────────

test('PresentationArbiter stops only the other presentation', () => {
  const stopped = [];
  const arbiter = new PresentationArbiter();
  arbiter.register('screen', () => stopped.push('screen'));
  arbiter.register('editor', () => stopped.push('editor'));
  arbiter.claim('screen');
  assert.deepEqual(stopped, ['editor']);
  arbiter.claim('editor');
  assert.deepEqual(stopped, ['editor', 'screen']);
});

// ── CallStorage ──────────────────────────────────────────────────────────────

test('CallStorage remembers the active call per tab and expires it', () => {
  const local = memoryStore();
  const tab = memoryStore();
  const storage = new CallStorage({ local, tab });
  assert.equal(storage.activeCall(), null);
  storage.rememberActiveCall({ roomId: 'r1', peerId: 'p1', name: 'Ada' });
  assert.deepEqual({ ...storage.activeCall(), savedAt: 0 }, { roomId: 'r1', peerId: 'p1', name: 'Ada', savedAt: 0 });
  assert.ok(tab.data.has('active-call'));
  tab.set('active-call', { roomId: 'r1', peerId: 'p1', name: 'Ada', savedAt: Date.now() - RESUME_MAX_AGE_MS - 1 });
  assert.equal(storage.activeCall(), null);
  tab.set('active-call', { roomId: 'r1', savedAt: Date.now() });
  assert.equal(storage.activeCall(), null, 'a record without a peer id is ignored');
  storage.forgetActiveCall();
  assert.equal(tab.data.has('active-call'), false);
});

test('CallStorage keeps the create draft per tab and the last room persistently', () => {
  const local = memoryStore();
  const tab = memoryStore();
  const storage = new CallStorage({ local, tab });
  assert.deepEqual(storage.drafts.load(), {});
  storage.drafts.save({ title: 'Standup', name: 'Ada' });
  assert.deepEqual(tab.get('create-draft'), { title: 'Standup', name: 'Ada' });
  assert.deepEqual(storage.drafts.load(), { title: 'Standup', name: 'Ada' });
  storage.drafts.clear();
  assert.deepEqual(storage.drafts.load(), {});
  assert.equal(storage.lastRoom(), '');
  storage.rememberLastRoom('12345678901');
  assert.equal(local.get('lastRoom'), '12345678901');
  assert.equal(storage.lastRoom(), '12345678901');
});

test('CallStorage defaults to real (namespaced) stores that tolerate a missing Web Storage', () => {
  const storage = new CallStorage();
  assert.equal(storage.activeCall(), null);
  assert.equal(storage.lastRoom(), '');
  assert.deepEqual(storage.drafts.load(), {});
});

// ── Call infrastructure and ports ────────────────────────────────────────────

test('createCallInfrastructure builds sessions over the meetings API and passes status through', async () => {
  const seen = [];
  const api = { status: async (...args) => { seen.push(args); return { ok: true }; } };
  const infra = createCallInfrastructure(api);
  const session = infra.session({ roomId: 'r1', peerId: 'p1', getName: () => 'Ada' });
  assert.ok(session instanceof RoomSession);
  assert.equal(session.roomId, 'r1');
  assert.deepEqual(await infra.status('r1', 'p1'), { ok: true });
  assert.deepEqual(seen, [['r1', 'p1']]);
  assert.equal(typeof infra.newPeerId(), 'string');
});

test('the peer transport is a no-op without a mesh and delegates once there is one', () => {
  let mesh = null;
  const transport = createPeerTransport(() => mesh);
  assert.equal(transport.send('p1', {}), undefined);
  assert.equal(transport.isLinked('p1'), false);
  const sent = [];
  mesh = {
    send: (...a) => sent.push(['send', ...a]), broadcast: (m) => sent.push(['broadcast', m]), isLinked: () => true,
    connect: (id) => sent.push(['connect', id]), drop: (id) => sent.push(['drop', id]),
    startScreen: () => sent.push(['startScreen']), stopScreen: () => sent.push(['stopScreen']),
  };
  transport.send('p1', 'm');
  transport.broadcast('b');
  transport.connect('p2');
  transport.drop('p2');
  transport.startScreen({});
  transport.stopScreen();
  assert.equal(transport.isLinked('p1'), true);
  assert.deepEqual(sent.map(([kind]) => kind), ['send', 'broadcast', 'connect', 'drop', 'startScreen', 'stopScreen']);
});

test('the room gateway and local devices resolve their target lazily', async () => {
  let session = null;
  let media = null;
  const room = createRoomGateway(() => session);
  const devices = createLocalDevices(() => media);
  session = { post: async (type, payload) => ({ type, payload }), standing: async () => 'member' };
  media = { micOn: true, camOn: false, setMic: async (on) => `mic:${on}`, setCamera: async (on) => `cam:${on}`, captureScreen: async () => 'screen' };
  assert.deepEqual(await room.post('chat', { text: 'hi' }), { type: 'chat', payload: { text: 'hi' } });
  assert.equal(await room.standing(), 'member');
  assert.equal(await devices.setMic(true), 'mic:true');
  assert.equal(await devices.setCamera(false), 'cam:false');
  assert.equal(await devices.captureScreen(), 'screen');
  assert.deepEqual([devices.micOn, devices.camOn], [true, false]);
});

// ── Read model ───────────────────────────────────────────────────────────────

test('the call read model reads and watches but cannot write', () => {
  const store = new Store({ panel: null });
  const events = new EventBus();
  const remote = new RemoteMediaRegistry({ levels: () => null, onChange: () => {} });
  const camera = {};
  remote.setCamera('p1', camera);
  const editor = { view: { fileName: 'a.js' }, sharedFile: 'b.js', available: true };
  const model = createCallReadModel({
    store, events, nameOf: (id) => `N-${id}`, remote, localStream: () => 'local', localScreen: () => null,
    editor: () => editor, chatEntries: () => ['e1'],
  });
  assert.equal(model.store.set, undefined);
  assert.equal(model.events.emit, undefined);
  const seen = [];
  model.store.watch(['panel'], (s) => seen.push(s.panel));
  model.events.on('reaction', (r) => seen.push(r));
  store.set({ panel: 'chat' });
  events.emit('reaction', 'boom');
  assert.deepEqual(seen, ['chat', 'boom']);
  assert.equal(model.store.get('panel'), 'chat');
  assert.equal(model.store.state.panel, 'chat');
  assert.equal(model.cameraOf('p1'), camera);
  assert.equal(model.screenOf('p1'), null);
  assert.equal(model.hasScreen('p1'), false);
  assert.equal(model.cameras().size, 1);
  assert.deepEqual([model.localStream(), model.localScreen(), model.nameOf('x')], ['local', null, 'N-x']);
  assert.deepEqual([model.followView(), model.sharedFile(), model.editorAvailable()], [{ fileName: 'a.js' }, 'b.js', true]);
  assert.deepEqual(model.chatEntries(), ['e1']);
  assert.ok(Object.isFrozen(model));
});

// ── Share banners ────────────────────────────────────────────────────────────

test('bannersMarkup shows the sharing and follow banners with their actions', () => {
  const none = { editorSharing: false, sharedFile: '', followSharer: '', followMuted: false, sharerName: '' };
  assert.equal(bannersMarkup(none), '');
  const sharing = String(bannersMarkup({ ...none, editorSharing: true, sharedFile: 'main.py' }));
  assert.match(sharing, /You're sharing your editor · main\.py/);
  assert.match(sharing, /data-action="stop-editor-share"/);
  assert.doesNotMatch(String(bannersMarkup({ ...none, editorSharing: true })), /·/);
  assert.equal(bannersMarkup({ ...none, followSharer: 'p1', sharerName: 'Ada' }), '', 'following: no banner');
  const muted = String(bannersMarkup({ ...none, followSharer: 'p1', followMuted: true, sharerName: '<Ada>' }));
  assert.match(muted, /&lt;Ada&gt; is sharing their editor/);
  assert.match(muted, /data-action="follow"/);
});
