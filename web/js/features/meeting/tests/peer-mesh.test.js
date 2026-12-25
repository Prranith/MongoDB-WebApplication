import test from 'node:test';
import assert from 'node:assert/strict';

import { PeerLink, isAlive, PENDING_GRACE_MS } from '../services/peer-link.js';
import { PeerMesh, keepsIncoming } from '../services/peer-mesh.js';
import { SignallingChannel } from '../services/signalling-channel.js';

globalThis.MediaStream ??= class MediaStream {};

/** Minimal PeerJS look-alikes: event emitters with the fields the mesh reads. */
class Emitter {
  #handlers = {};
  on(type, fn) { (this.#handlers[type] ??= []).push(fn); }
  emit(type, ...args) { (this.#handlers[type] ?? []).forEach((fn) => fn(...args)); }
}

class FakeConnection extends Emitter {
  constructor(peer, metadata) {
    super();
    this.peer = peer;
    this.metadata = metadata;
    this.open = false;
    this.closed = false;
    this.sent = [];
  }
  close() { if (this.closed) return; this.closed = true; this.open = false; this.emit('close'); }
  send(message) { this.sent.push(message); }
  answer(stream) { this.answered = stream; }
}

class FakePeer extends Emitter {
  static last = null;
  constructor(id, options) {
    super();
    this.id = id;
    this.options = options;
    this.destroyed = false;
    this.disconnected = false;
    this.calls = [];
    this.connections = [];
    this.reconnects = 0;
    FakePeer.last = this;
  }
  call(peerId, stream, { metadata }) { const c = new FakeConnection(peerId, metadata); c.stream = stream; this.calls.push(c); return c; }
  connect(peerId, { metadata }) { const c = new FakeConnection(peerId, metadata); this.connections.push(c); return c; }
  destroy() { this.destroyed = true; }
  reconnect() { this.reconnects += 1; }
}

const ME = 'peer-5';

async function openMesh(peerId = ME) {
  const mesh = new PeerMesh({ Peer: FakePeer, peerId, getStream: () => 'camera-stream', getName: () => 'Ada' });
  const events = [];
  for (const type of ['open', 'reconnected', 'disconnected', 'link-open', 'data', 'stream', 'screen', 'link-closed']) {
    mesh.on(type, (payload) => events.push([type, payload]));
  }
  const opened = mesh.open();
  const peer = FakePeer.last;
  peer.emit('open');
  await opened;
  return { mesh, peer, events };
}

test('helpers: liveness grace period and the glare rule', () => {
  assert.equal(isAlive(null, 0), false);
  assert.equal(isAlive({ open: true }, 0), true);
  assert.equal(isAlive({ open: false }, 1000, 1000 + PENDING_GRACE_MS - 1), true);
  assert.equal(isAlive({ open: false }, 1000, 1000 + PENDING_GRACE_MS), false);
  assert.equal(keepsIncoming('peer-1', 'peer-5'), true);
  assert.equal(keepsIncoming('peer-9', 'peer-5'), false);
});

test('signalling: opens with ICE servers, reports reconnects and rejects a taken id', async () => {
  const seen = [];
  const listener = new Proxy({}, { get: (_, key) => (...args) => seen.push([key, ...args]) });
  const channel = new SignallingChannel({ Peer: FakePeer, peerId: ME, listener });
  const opened = channel.open();
  const peer = FakePeer.last;
  assert.ok(Array.isArray(peer.options.config.iceServers));
  peer.emit('open');
  await opened;
  peer.emit('open');
  assert.deepEqual(seen.map(([k]) => k), ['open', 'reconnected']);
  assert.equal(channel.connected, true);
  peer.emit('error', { type: 'peer-unavailable', message: 'Could not connect to peer peer-abc123' });
  assert.deepEqual(seen.at(-1), ['peerUnavailable', 'peer-abc123']);
  channel.destroy();
  assert.equal(peer.destroyed, true);
  assert.equal(channel.exists, false);
  assert.equal(channel.call('peer-1', null, {}), null);

  const taken = new SignallingChannel({ Peer: FakePeer, peerId: ME, listener });
  const failing = taken.open();
  FakePeer.last.emit('error', { type: 'unavailable-id' });
  await assert.rejects(failing, (error) => error.code === 'PEER_ID_TAKEN');
});

test('signalling: retries with back-off after losing the server', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const seen = [];
  const listener = new Proxy({}, { get: (_, key) => () => seen.push(key) });
  const channel = new SignallingChannel({ Peer: FakePeer, peerId: ME, listener });
  channel.open().catch(() => {});
  const peer = FakePeer.last;
  peer.disconnected = true;
  peer.emit('disconnected');
  assert.deepEqual(seen, ['disconnected']);
  t.mock.timers.tick(1000);
  assert.equal(peer.reconnects, 1);
  t.mock.timers.tick(1999);
  assert.equal(peer.reconnects, 1);
  t.mock.timers.tick(1);
  assert.equal(peer.reconnects, 2);
  channel.destroy();
  t.mock.timers.tick(60_000);
  assert.equal(peer.reconnects, 2);
});

test('mesh: dials a camera call and a data connection once, then exchanges data', async () => {
  const { mesh, peer, events } = await openMesh();
  mesh.connect('peer-7');
  mesh.connect('peer-7');
  mesh.connect(ME);
  assert.equal(peer.calls.length, 1);
  assert.equal(peer.connections.length, 1);
  assert.deepEqual(peer.calls[0].metadata, { kind: 'camera', name: 'Ada' });
  assert.equal(mesh.isLinked('peer-7'), true);

  const data = peer.connections[0];
  assert.equal(mesh.send('peer-7', 'hi'), false, 'not open yet');
  data.open = true;
  data.emit('open');
  data.emit('data', { type: 'presence' });
  mesh.broadcast('all');
  assert.deepEqual(data.sent, ['all']);
  assert.deepEqual(events.filter(([type]) => type !== 'open'), [
    ['link-open', { peerId: 'peer-7' }], ['data', { peerId: 'peer-7', data: { type: 'presence' } }],
  ]);

  peer.calls[0].emit('stream', 'remote-stream');
  assert.deepEqual(events.at(-1), ['stream', { peerId: 'peer-7', stream: 'remote-stream' }]);
});

test('mesh: a peer is dropped once both its call and data connection closed', async () => {
  const { mesh, peer, events } = await openMesh();
  mesh.connect('peer-7');
  peer.calls[0].close();
  assert.deepEqual(events.at(-1), ['stream', { peerId: 'peer-7', stream: null }]);
  assert.equal(mesh.isLinked('peer-7'), true, 'data connection still pending');
  peer.connections[0].close();
  assert.deepEqual(events.slice(-3).map(([type]) => type), ['stream', 'screen', 'link-closed']);
  assert.equal(mesh.isLinked('peer-7'), false);
});

test('mesh: glare keeps the connection started by the smaller peer id', async () => {
  const { mesh, peer } = await openMesh();
  mesh.connect('peer-9');
  mesh.connect('peer-1');
  const fromBigger = new FakeConnection('peer-9', { kind: 'camera' });
  const fromSmaller = new FakeConnection('peer-1', { kind: 'camera' });
  peer.emit('call', fromBigger);
  peer.emit('call', fromSmaller);
  assert.equal(fromBigger.closed, true, 'ours wins against a bigger id');
  assert.equal(fromSmaller.answered, 'camera-stream', 'theirs wins against a smaller id');
  assert.equal(peer.calls.find((c) => c.peer === 'peer-1').closed, true, 'our crossing call is replaced');

  const dataFromBigger = new FakeConnection('peer-9', { kind: 'codeleaf-meeting' });
  const stranger = new FakeConnection('peer-3', { kind: 'other-app' });
  peer.emit('connection', dataFromBigger);
  peer.emit('connection', stranger);
  assert.equal(dataFromBigger.closed, true);
  assert.equal(stranger.closed, true);
});

test('mesh: screens go out on their own calls and come in receive-only', async () => {
  const { mesh, peer, events } = await openMesh();
  mesh.connect('peer-7');
  mesh.startScreen('screen-stream');
  const screenOut = peer.calls.find((c) => c.metadata.kind === 'screen');
  assert.equal(screenOut.stream, 'screen-stream');
  mesh.stopScreen();
  assert.equal(screenOut.closed, true);

  const incoming = new FakeConnection('peer-7', { kind: 'screen' });
  peer.emit('call', incoming);
  assert.ok(incoming.answered instanceof MediaStream);
  incoming.emit('stream', 'their-screen');
  incoming.close();
  assert.deepEqual(events.slice(-2), [['screen', { peerId: 'peer-7', stream: 'their-screen' }], ['screen', { peerId: 'peer-7', stream: null }]]);
});

test('mesh: a data channel opening while presenting starts the screen for that peer', async () => {
  const { mesh, peer } = await openMesh();
  mesh.startScreen('screen-stream');
  mesh.connect('peer-7');
  assert.equal(peer.calls.filter((c) => c.metadata.kind === 'screen').length, 0);
  peer.connections[0].open = true;
  peer.connections[0].emit('open');
  assert.equal(peer.calls.filter((c) => c.metadata.kind === 'screen').length, 1);
});

test('mesh: replacing a track the call lacks dials an upgrade call', async (t) => {
  const { mesh, peer } = await openMesh();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  mesh.connect('peer-7');
  const replaced = [];
  peer.calls[0].peerConnection = {
    addEventListener() {},
    getTransceivers: () => [{ receiver: { track: { kind: 'audio' } }, sender: { replaceTrack: async (t) => replaced.push(t) } }],
  };
  mesh.replaceTrack('audio', 'mic-track');
  mesh.replaceTrack('video', 'cam-track');
  assert.deepEqual(replaced, ['mic-track']);
  const upgrade = peer.calls.at(-1);
  assert.deepEqual(upgrade.metadata, { kind: 'camera', name: 'Ada', upgrade: true });
  upgrade.emit('stream', 'new-stream');
  assert.equal(peer.calls[0].closed, true, 'the old call closes once the upgrade streams');
});

test('mesh: peer-unavailable drops the peer; destroy closes everything and refuses new calls', async () => {
  const { mesh, peer, events } = await openMesh();
  mesh.connect('peer-abc');
  peer.emit('error', { type: 'peer-unavailable', message: 'Could not connect to peer peer-abc' });
  assert.deepEqual(events.at(-1), ['link-closed', { peerId: 'peer-abc' }]);

  mesh.connect('peer-7');
  const [call, data] = [peer.calls.at(-1), peer.connections.at(-1)];
  mesh.destroy();
  assert.equal(call.closed && data.closed, true);
  assert.equal(peer.destroyed, true);
  const late = new FakeConnection('peer-8', { kind: 'camera' });
  peer.emit('call', late);
  assert.equal(late.closed, true);
  mesh.connect('peer-8');
  assert.equal(peer.calls.at(-1), call);
});

test('PeerLink ignores events from a connection it replaced', () => {
  const emitted = [];
  const link = new PeerLink('peer-2', { emit: (type, payload) => emitted.push([type, payload]), dataOpen: () => {}, idle: () => emitted.push(['idle']) });
  const first = new FakeConnection('peer-2', {});
  const second = new FakeConnection('peer-2', {});
  link.adoptCall(first);
  link.releaseCall();
  link.adoptCall(second);
  assert.equal(first.closed, true);
  first.emit('stream', 'stale');
  assert.deepEqual(emitted, []);
  second.emit('stream', 'live');
  assert.deepEqual(emitted, [['stream', { peerId: 'peer-2', stream: 'live' }]]);
});
