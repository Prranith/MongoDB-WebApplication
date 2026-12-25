import test from 'node:test';
import assert from 'node:assert/strict';

import { EventBus } from '../../../core/events.js';
import { Store } from '../../../core/store.js';
import { EXITS, MeetingCall } from '../controller/meeting-call.js';
import { MeetingService } from '../controller/meeting-service.js';
import { endedMessage } from '../model/protocol.js';

const ROOM = '12345678901';
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Fake infrastructure (Abstract Factory double) that records what the call did. */
function fakeInfra({ join, mediaError = null, standing = 'member' } = {}) {
  const did = [];
  const parts = {};
  const infra = {
    did,
    parts,
    session(opts) {
      const bus = new EventBus();
      parts.session = {
        opts,
        bus,
        on: (type, handler) => bus.on(type, handler),
        join: join ?? (async () => ({ title: 'Standup', isHost: true, isCreator: true, hostPeerId: 'host', roomId: ROOM })),
        start: () => did.push('session.start'),
        stop: () => did.push('session.stop'),
        leave: async () => { did.push('session.leave'); },
        end: async () => { did.push('session.end'); },
        remove: async (id) => { did.push(['session.remove', id]); },
        leaveOnUnload: () => did.push('session.leaveOnUnload'),
        loadHistory: async () => [],
        peers: async () => [],
        standing: async () => standing,
        post: async (type, payload) => ({ id: `e${did.length}`, type, peerId: opts.peerId, payload }),
      };
      return parts.session;
    },
    media(opts) {
      parts.media = { opts, micOn: true, camOn: false, stream: { id: 'local' }, start: async () => mediaError, release: () => did.push('media.release') };
      return parts.media;
    },
    levels: () => ({ watch() {}, unwatch() {}, dispose: () => did.push('levels.dispose') }),
    mesh(opts) {
      const bus = new EventBus();
      parts.mesh = {
        opts,
        bus,
        on: (type, handler) => bus.on(type, handler),
        open: async () => { did.push('mesh.open'); },
        destroy: () => did.push('mesh.destroy'),
        send: (id, message) => did.push(['mesh.send', id, message.t]),
        broadcast: (message) => did.push(['mesh.broadcast', message.t]),
        isLinked: () => true,
        connect() {},
        drop() {},
      };
      return parts.mesh;
    },
    loadPeer: async () => { did.push('loadPeer'); return function Peer() {}; },
    newPeerId: () => 'peer-new',
    status: async () => ({ participants: [], isHost: true, hostPeerId: 'peer-new' }),
  };
  return infra;
}

function fakeStorage() {
  const log = [];
  return {
    log,
    rememberActiveCall: (call) => log.push(['remember', call]),
    rememberLastRoom: (roomId) => log.push(['lastRoom', roomId]),
    forgetActiveCall: () => log.push(['forget']),
  };
}

function callHarness(infraOptions, options = { roomId: ROOM, name: 'Ada' }) {
  const infra = fakeInfra(infraOptions);
  const storage = fakeStorage();
  const notified = [];
  let exits = 0;
  const call = new MeetingCall({
    infra,
    storage,
    notify: { message: (...a) => notified.push(a), failure: (...a) => notified.push(a) },
    navigation: { currentPath: () => '/meetings', go() {} },
    screenMode: { exit: () => { exits += 1; } },
    workspaceSession: () => null,
  }, options);
  return { call, infra, storage, notified, exits: () => exits };
}

// ── MeetingCall ──────────────────────────────────────────────────────────────

test('MeetingCall.start joins, opens devices and the mesh in order, then goes live and remembers the call', async () => {
  const { call, infra, storage } = callHarness();
  assert.equal(call.store.get('peerId'), 'peer-new');
  await call.start();
  assert.equal(call.store.get('phase'), 'live');
  assert.equal(call.live, true);
  assert.deepEqual(infra.did.slice(0, 3), ['loadPeer', 'mesh.open', 'session.start']);
  assert.deepEqual(storage.log, [['remember', { roomId: ROOM, peerId: 'peer-new', name: 'Ada' }], ['lastRoom', ROOM]]);
  assert.deepEqual([call.store.get('title'), call.store.get('isHost'), call.store.get('mic')], ['Standup', true, true]);
  assert.equal(infra.parts.session.opts.peerId, 'peer-new');
  assert.equal(infra.parts.session.opts.getName(), 'Ada');
  assert.equal(call.readModel.localStream(), infra.parts.media.stream);
  assert.deepEqual(call.chat.entries.map((e) => e.text), ['You joined 123 4567 8901']);
});

test('MeetingCall reuses a peer id after a reload and warns when devices are unavailable', async () => {
  const { call, notified } = callHarness({ mediaError: Object.assign(new Error('x'), { name: 'NotFoundError' }) }, { roomId: ROOM, name: 'Ada', peerId: 'peer-old' });
  assert.equal(call.store.get('peerId'), 'peer-old');
  await call.start();
  assert.equal(notified.length, 1);
  assert.match(notified[0][0], /You can retry from the controls\.$/);
  assert.deepEqual(notified[0][1], { kind: 'warning', timeout: 8000 });
});

test('MeetingCall: a refused join ends without an exit card, leaves and rethrows', async () => {
  const { call, infra } = callHarness({ join: async () => { throw new Error('Meeting not found'); } });
  await assert.rejects(call.start(), /Meeting not found/);
  assert.deepEqual([call.store.get('phase'), call.store.get('exit')], ['ended', null]);
  assert.ok(infra.did.includes('session.leave'));
  assert.ok(!infra.did.includes('loadPeer'));
});

test('MeetingCall: closing while joining aborts the start', async () => {
  const { call } = callHarness();
  const started = call.start();
  call.finish('left');
  await assert.rejects(started, /closed while joining/);
  assert.equal(call.store.get('exit'), null);
});

test('MeetingCall.finish shows the exit card, forgets the call, releases everything once', async () => {
  const { call, infra, storage, exits } = callHarness();
  await call.start();
  call.finish('left');
  assert.equal(call.store.get('phase'), 'ended');
  assert.deepEqual(call.store.get('exit'), EXITS.left);
  assert.deepEqual(storage.log.at(-1), ['forget']);
  assert.equal(exits(), 1);
  for (const step of ['session.stop', 'mesh.destroy', 'media.release', 'levels.dispose']) assert.ok(infra.did.includes(step), step);
  const before = infra.did.length;
  call.finish('ended');
  assert.equal(infra.did.length, before);
  assert.equal(storage.log.filter(([kind]) => kind === 'forget').length, 1);
  assert.deepEqual(call.store.get('exit'), EXITS.left);
});

test('MeetingCall.leave tells the server, endForEveryone tells the peers too', async () => {
  const leaving = callHarness();
  await leaving.call.leave();
  assert.ok(!leaving.infra.did.includes('session.leave'), 'not live yet');
  await leaving.call.start();
  await leaving.call.leave();
  assert.ok(leaving.infra.did.includes('session.leave'));
  assert.deepEqual(leaving.call.store.get('exit'), EXITS.left);

  const ending = callHarness();
  await ending.call.start();
  await ending.call.endForEveryone();
  assert.ok(ending.infra.did.includes('session.end'));
  assert.deepEqual(ending.infra.did.find((d) => d[0] === 'mesh.broadcast' && d[1] === endedMessage().t), ['mesh.broadcast', endedMessage().t]);
  assert.deepEqual(ending.call.store.get('exit'), EXITS['ended-by-me']);
});

test('MeetingCall: a trusted "ended" message is confirmed with the server before finishing', async () => {
  const { call, infra } = callHarness({ standing: 'ended' });
  await call.start();
  call.store.set({ hostPeerId: 'host' });
  infra.parts.mesh.bus.emit('data', { peerId: 'host', data: endedMessage() });
  await tick();
  assert.deepEqual(call.store.get('exit'), EXITS.ended);
});

test('MeetingCall: server events end or remove the call; unload keeps the resume record', async () => {
  const removed = callHarness();
  await removed.call.start();
  removed.infra.parts.session.bus.emit('removed');
  assert.deepEqual(removed.call.store.get('exit'), EXITS.removed);

  const unloading = callHarness();
  await unloading.call.start();
  unloading.call.unload();
  assert.ok(unloading.infra.did.includes('session.leaveOnUnload'));
  assert.ok(!unloading.storage.log.some(([kind]) => kind === 'forget'));
});

// ── MeetingService ───────────────────────────────────────────────────────────

/** A MeetingCall double driven by the service. */
function stubCall({ roomId, fail = false }) {
  const store = new Store({ phase: 'idle', exit: null, mini: false, panel: null });
  return {
    roomId,
    store,
    async start() {
      store.set({ phase: 'joining' });
      if (fail) { store.set({ phase: 'ended', exit: null }); throw new Error('nope'); }
      store.set({ phase: 'live' });
    },
    finish: () => store.set({ phase: 'ended', exit: { title: 'bye' } }),
    unload() {},
  };
}

function serviceHarness({ path = '/meetings', saved = null, fail = false } = {}) {
  const docks = [];
  const calls = [];
  const went = [];
  const storage = { forgot: 0, activeCall: () => saved, forgetActiveCall() { storage.forgot += 1; } };
  let current = path;
  const service = new MeetingService({
    storage,
    navigation: { currentPath: () => current, go: (to) => went.push(to) },
    createCall: (options) => { const call = stubCall({ ...options, fail }); calls.push([options, call]); return call; },
    createDock: (call, { onDismiss }) => {
      const dock = { call, onDismiss, destroyed: false, destroy() { dock.destroyed = true; } };
      docks.push(dock);
      return dock;
    },
  });
  return { service, docks, calls, went, storage, setPath: (p) => { current = p; } };
}

test('MeetingService.join creates the call and its dock; a failed start removes the dock', async () => {
  const ok = serviceHarness();
  const call = await ok.service.join({ roomId: ROOM, name: 'Ada' });
  assert.equal(ok.docks.length, 1);
  assert.equal(ok.docks[0].call, call);
  assert.equal(ok.service.current, call);
  assert.equal(ok.service.isIn(ROOM), true);
  await assert.rejects(ok.service.join({ roomId: '10987654321', name: 'Ada' }), /already in another meeting/);

  const failing = serviceHarness({ fail: true });
  await assert.rejects(failing.service.join({ roomId: ROOM, name: 'Ada' }), /nope/);
  assert.equal(failing.docks[0].destroyed, true);
  assert.equal(failing.service.current, null);
});

test('MeetingService.resume skips another meeting page and minimises on other pages', async () => {
  const saved = { roomId: ROOM, peerId: 'peer-old', name: 'Ada' };
  const other = serviceHarness({ path: '/meetings/10987654321', saved });
  await other.service.resume();
  assert.equal(other.calls.length, 0);

  const elsewhere = serviceHarness({ path: '/workspace', saved });
  await elsewhere.service.resume();
  assert.deepEqual(elsewhere.calls[0][0], { roomId: ROOM, name: 'Ada', peerId: 'peer-old' });
  assert.equal(elsewhere.service.current.store.get('mini'), true);

  const own = serviceHarness({ path: `/meetings/${ROOM}`, saved });
  await own.service.resume();
  assert.equal(own.service.current.store.get('mini'), false);

  const failing = serviceHarness({ path: '/workspace', saved, fail: true });
  await failing.service.resume();
  assert.equal(failing.storage.forgot, 1);
});

test('MeetingService: dismissing the exit card closes the dock and returns to the lobby from meeting pages', async () => {
  const h = serviceHarness({ path: `/meetings/${ROOM}` });
  const call = await h.service.join({ roomId: ROOM, name: 'Ada' });
  call.finish('left');
  h.docks[0].onDismiss();
  assert.equal(h.docks[0].destroyed, true);
  assert.deepEqual(h.went, ['/meetings']);
  h.setPath('/workspace');
  await h.service.join({ roomId: ROOM, name: 'Ada' });
  h.docks[1].onDismiss();
  assert.deepEqual(h.went, ['/meetings']);
});
