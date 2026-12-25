/**
 * One meeting call from join to exit: owns the local media, the peer mesh and
 * the server session, and exposes the actions the dock offers. Everything the
 * views render lives in `store`; one-off happenings (reaction bursts) go
 * through `events`.
 *
 * Phases: idle → joining → live → ended. On "ended", `store.exit` explains why
 * and every device, connection, timer and listener has been released.
 *
 * Patterns: Mediator (the colleagues Activity, MediaControls, EditorControls
 * and PeerSync receive narrow ports from call-context.js, never the call);
 * Abstract Factory (all infrastructure comes from the injected `infra`);
 * Facade (`readModel` is the read-only face the views render from).
 */
import { EventBus } from '../../../core/events.js';
import { Store } from '../../../core/store.js';
import { ChatLog } from '../model/chat.js';
import { displayRoomId } from '../model/room-id.js';
import { endedMessage, forceLeaveMessage } from '../model/protocol.js';
import { mediaErrorMessage } from '../services/local-media.js';
import { RemoteMediaRegistry } from '../services/remote-media.js';
import { Activity } from './activity.js';
import { createLocalDevices, createPeerTransport, createRoomGateway } from './call-context.js';
import { createCallReadModel } from './call-read-model.js';
import { EditorControls } from './editor-controls.js';
import { MediaControls } from './media-controls.js';
import { PeerSync } from './peer-sync.js';
import { PresentationArbiter } from './presentation-arbiter.js';

export const EXITS = Object.freeze({
  left: { title: 'Thanks for joining CodeLeaf Meeting', message: 'You have left the meeting. We hope to see you again soon.' },
  'ended-by-me': { title: 'Meeting ended', message: 'The meeting has ended for everyone. Thanks for hosting on CodeLeaf.' },
  ended: { title: 'Meeting ended by the host', message: 'The host ended this meeting for everyone. Thanks for joining CodeLeaf Meeting.' },
  removed: { title: 'You were removed from the meeting', message: 'The host removed you from this meeting.' },
});

/** The initial call state; views subscribe to the keys they render. */
function initialState({ roomId, name, peerId }) {
  return {
    phase: 'idle', roomId, display: displayRoomId(roomId), title: 'CodeLeaf Meeting', peerId, name,
    isHost: false, isCreator: false, hostPeerId: '',
    mic: false, cam: false, screen: false, editorSharing: false, hand: false,
    participants: {}, talking: {}, pinned: null, selfHidden: false,
    panel: null, chatTarget: '', chatVersion: 0, unread: 0, search: '',
    mini: false, offline: false, signalling: true, startedAt: 0, mediaVersion: 0,
    follow: { sharer: '', muted: false }, followVersion: 0, exit: null,
  };
}

/** Merge an optional patch (object or state => object) into a mediaVersion bump. */
const bumpMedia = (patch) => (state) => ({
  mediaVersion: state.mediaVersion + 1,
  ...(typeof patch === 'function' ? patch(state) : patch),
});

export class MeetingCall {
  store;
  events = new EventBus();
  chat = new ChatLog();
  #infra;
  #storage;
  #notify;
  #screenMode;
  #session = null;
  #media = null;
  #mesh = null;
  #levels = null;
  #remote;
  #transport;
  #peers;
  #offMesh = null;
  #offSession = [];

  /**
   * @param {object} deps
   * @param {import('../services/call-infrastructure.js').CallInfrastructure} deps.infra
   * @param {import('../services/call-storage.js').CallStorage} deps.storage
   * @param {{message: Function, failure: Function}} deps.notify
   * @param {{currentPath: () => string, go: (path: string) => void}} deps.navigation
   * @param {{exit: () => void}} deps.screenMode  leaves fullscreen
   * @param {() => object|null} deps.workspaceSession  the "workspace.session" extension, if installed
   * @param {{roomId: string, name: string, peerId?: string}} options  peerId: reuse after a reload
   */
  constructor({ infra, storage, notify, navigation, screenMode, workspaceSession }, { roomId, name, peerId }) {
    this.#infra = infra;
    this.#storage = storage;
    this.#notify = notify;
    this.#screenMode = screenMode;
    const store = new Store(initialState({ roomId, name, peerId: peerId || infra.newPeerId() }));
    this.store = store;
    const nameOf = (id) => this.nameOf(id);
    const presence = () => this.broadcastPresence();
    const arbiter = new PresentationArbiter();
    this.#transport = createPeerTransport(() => this.#mesh);
    this.#remote = new RemoteMediaRegistry({ levels: () => this.#levels, onChange: (patch) => store.set(bumpMedia(patch)) });
    const transport = this.#transport;
    this.activity = new Activity({ store, chat: this.chat, events: this.events, nameOf, room: createRoomGateway(() => this.#session), transport, presence, notify });
    this.mediaControls = new MediaControls({ store, media: createLocalDevices(() => this.#media), transport, presence, activity: this.activity, arbiter, notify });
    this.editorControls = new EditorControls({ store, transport, nameOf, presence, activity: this.activity, arbiter, workspaceSession, navigation, notify });
    const editor = this.editorControls;
    this.#peers = new PeerSync({
      store, transport, remoteMedia: this.#remote, activity: this.activity, notify,
      editor: { peerGone: (id) => editor.peerGone(id), receive: (id, message) => editor.receive(id, message), sendFullTo: (id) => editor.sendFullTo(id) },
      onHostSignal: (_, expected) => this.#hostSignal(expected),
    });
    arbiter.register('screen', () => this.mediaControls.stopScreen());
    arbiter.register('editor', () => this.editorControls.stopShare({ quiet: true }));
    this.readModel = this.#createReadModel();
  }

  get roomId() { return this.store.get('roomId'); }
  get live() { return this.store.get('phase') === 'live'; }

  /** A participant's name (for chat targets and notices). */
  nameOf(peerId) {
    return this.store.get('participants')[peerId]?.name ?? 'a participant';
  }

  /**
   * Join the room on the server, open camera/mic and the peer mesh.
   * Rejects (after cleaning up) when the meeting cannot be joined.
   */
  async start() {
    const { store } = this;
    const infra = this.#infra;
    store.set({ phase: 'joining' });
    this.#session = infra.session({ roomId: this.roomId, peerId: store.get('peerId'), getName: () => store.get('name') });
    try {
      const joined = await this.#session.join();
      store.set({ title: joined.title, isHost: joined.isHost, isCreator: joined.isCreator, hostPeerId: joined.hostPeerId, roomId: joined.roomId || this.roomId });
      const Peer = await infra.loadPeer();
      this.#media = infra.media({
        onTrack: (kind, track) => this.#mesh?.replaceTrack(kind, track),
        onDeviceLost: (kind) => this.#deviceLost(kind),
      });
      const mediaError = await this.#media.start();
      if (mediaError) this.#notify.message(`${mediaErrorMessage(mediaError, 'camera and microphone')} You can retry from the controls.`, { kind: 'warning', timeout: 8000 });
      store.set({ mic: this.#media.micOn, cam: this.#media.camOn });
      this.#levels = infra.levels((peerId, talking) => store.set((s) => ({ talking: { ...s.talking, [peerId]: talking } })));
      this.#mesh = infra.mesh({ Peer, peerId: store.get('peerId'), getStream: () => this.#media.stream, getName: () => store.get('name') });
      this.#offMesh = this.#peers.wire(this.#mesh);
      await this.#mesh.open();
      if (store.get('phase') !== 'joining') throw new Error('The call was closed while joining.');
    } catch (error) {
      await this.#abort();
      throw error;
    }
    this.#goLive();
  }

  /** Send our presence to every connected peer. */
  broadcastPresence() {
    this.#transport.broadcast(this.#peers.presence());
  }

  /** Leave the meeting (the room continues for the others). */
  async leave() {
    if (!this.live) return;
    await this.#session.leave();
    this.finish('left');
  }

  /** Host: end the meeting for everyone. Rejects when the server refuses. */
  async endForEveryone() {
    if (!this.live) return;
    await this.#session.end();
    this.#mesh.broadcast(endedMessage());
    this.finish('ended-by-me');
  }

  /** Host: remove a participant. Rejects when the server refuses. */
  async remove(peerId) {
    if (!this.live) return;
    const name = this.nameOf(peerId);
    await this.#session.remove(peerId);
    this.#mesh.send(peerId, forceLeaveMessage());
    this.activity.announce('removed', peerId);
    this.activity.system(`${name} was removed from the meeting`);
    this.#peers.forget(peerId);
  }

  /** The page is unloading: best-effort leave, release devices, keep the resume record. */
  unload() {
    if (this.store.get('phase') === 'idle' || this.store.get('phase') === 'ended') return;
    this.#session?.leaveOnUnload();
    this.#release();
  }

  /**
   * Stop the call for good and record why ('left' | 'ended' | 'ended-by-me' | 'removed').
   */
  finish(reason) {
    if (this.store.get('phase') === 'ended') return;
    this.#session?.stop();
    this.#release();
    this.#storage.forgetActiveCall();
    this.#screenMode.exit();
    this.store.set({ phase: 'ended', exit: EXITS[reason] ?? EXITS.left, mini: false, panel: null });
  }

  #createReadModel() {
    return createCallReadModel({
      store: this.store,
      events: this.events,
      nameOf: (id) => this.nameOf(id),
      remote: this.#remote,
      localStream: () => this.#media?.stream ?? null,
      localScreen: () => this.mediaControls.localScreen,
      editor: () => this.editorControls,
      chatEntries: () => this.chat.entries,
    });
  }

  #goLive() {
    const { store } = this;
    const session = this.#session;
    store.set({ phase: 'live', startedAt: Date.now() });
    this.#storage.rememberActiveCall({ roomId: this.roomId, peerId: store.get('peerId'), name: store.get('name') });
    this.#storage.rememberLastRoom(this.roomId);
    this.#offSession = [
      session.on('status', (status) => this.#peers.applyStatus(status)),
      session.on('activity', (items) => this.activity.ingest(items)),
      session.on('ended', () => this.finish('ended')),
      session.on('removed', () => this.finish('removed')),
      session.on('connection', ({ ok }) => store.set({ offline: !ok })),
    ];
    session.start();
    this.activity.system(`You joined ${store.get('display')}`);
    this.#infra.status(this.roomId, store.get('peerId')).then((status) => this.#peers.applyStatus(status)).catch(() => {});
    session.loadHistory().then((items) => this.activity.ingest(items, { history: true })).catch(() => {});
    session.peers().then((ids) => this.#peers.dialAll(ids)).catch(() => {});
  }

  /** A trusted host control message arrived: it is only a hint, so confirm it with the server. */
  async #hostSignal(expected) {
    const standing = await this.#session.standing();
    if (standing === 'ended' || standing === 'removed') this.finish(standing);
    else if (expected === 'ended' && standing === 'unknown') this.finish('ended');
  }

  async #abort() {
    const joined = this.#session;
    this.#release();
    this.store.set({ phase: 'ended', exit: null });
    await joined?.leave();
  }

  /** A camera or microphone ended on its own: reflect it as switched off, for us and for peers. */
  #deviceLost(kind) {
    const what = kind === 'video' ? 'camera' : 'microphone';
    this.store.set((state) => (kind === 'video'
      ? { cam: false, mediaVersion: state.mediaVersion + 1 }
      : { mic: false }));
    this.broadcastPresence();
    this.#notify.message(`Your ${what} was disconnected. Turn it back on from the controls.`, { kind: 'warning', timeout: 7000 });
  }

  /** Release devices, connections, timers and subscriptions (idempotent). */
  #release() {
    this.editorControls.dispose();
    this.#offSession.forEach((off) => off());
    this.#offSession = [];
    this.#offMesh?.();
    this.#offMesh = null;
    this.mediaControls.releaseScreen();
    this.#mesh?.destroy();
    this.#mesh = null;
    this.#media?.release();
    this.#levels?.dispose();
    this.#levels = null;
    this.#remote.clear({ screen: false, editorSharing: false });
  }
}
