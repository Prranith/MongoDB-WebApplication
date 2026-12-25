/**
 * Keeps the roster, the peer links and the remote media in step:
 *  - server status → roster (names, host), join/leave notices, who to dial;
 *  - mesh events → streams, connection flags, presence and control messages.
 *
 * Dialling rule: a newcomer dials everyone right after joining; afterwards a
 * missing link is re-dialled by the peer with the smaller id, or by either
 * side once it has been missing for a while (the mesh resolves glare).
 *
 * A MeetingCall colleague (Mediator) with narrow ports. Peer messages are
 * dispatched through a Command map; a trusted host control message is only
 * reported to the call, which confirms it with the server.
 */
import { hostChangeNotice, trustedHostMessage } from '../model/host-rules.js';
import { SELF } from '../model/layout.js';
import { applyPresence, mergeRoster, patchParticipant, removeParticipant } from '../model/participants.js';
import { MSG, parseMessage, presenceMessage } from '../model/protocol.js';

const RETRY_EVERY_MS = 8000;
const EITHER_SIDE_AFTER_MS = 12_000;

export class PeerSync {
  #store;
  #transport;
  #remote;
  #activity;
  #editor;
  #notify;
  #onHostSignal;
  #rosterLoaded = false;
  #unlinkedSince = new Map();
  #lastDial = new Map();

  /**
   * @param {object} deps
   * @param {import('../../../core/store.js').Store} deps.store
   * @param {{send: Function, isLinked: Function, connect: Function, drop: Function}} deps.transport
   * @param {import('../services/remote-media.js').RemoteMediaRegistry} deps.remoteMedia
   * @param {{system: Function, ingest: Function}} deps.activity
   * @param {{peerGone: Function, receive: Function, sendFullTo: Function}} deps.editor
   * @param {{message: Function}} deps.notify
   * @param {(peerId: string, expected: 'removed'|'ended') => void} deps.onHostSignal  a trusted host control message arrived
   */
  constructor({ store, transport, remoteMedia, activity, editor, notify, onHostSignal }) {
    this.#store = store;
    this.#transport = transport;
    this.#remote = remoteMedia;
    this.#activity = activity;
    this.#editor = editor;
    this.#notify = notify;
    this.#onHostSignal = onHostSignal;
  }

  /** Subscribe to the mesh; returns an unsubscribe function. */
  wire(mesh) {
    const offs = [
      mesh.on('link-open', ({ peerId }) => this.#linkOpened(peerId)),
      mesh.on('link-closed', ({ peerId }) => this.#linkClosed(peerId)),
      mesh.on('data', ({ peerId, data }) => this.#message(peerId, data)),
      mesh.on('stream', ({ peerId, stream }) => this.#remote.setCamera(peerId, stream || null)),
      mesh.on('screen', ({ peerId, stream }) => this.#remote.setScreen(peerId, stream || null, stream ? { pinned: null } : undefined)),
      mesh.on('disconnected', () => this.#store.set({ signalling: false })),
      mesh.on('reconnected', () => this.#store.set({ signalling: true })),
    ];
    return () => offs.forEach((off) => off());
  }

  /** Dial every peer already in the room (called once after joining). */
  dialAll(peerIds) {
    peerIds.forEach((peerId) => this.#dial(peerId));
  }

  /** Apply a server status (the poll). */
  applyStatus(status) {
    const store = this.#store;
    const activity = this.#activity;
    const wasHost = store.get('isHost');
    const { participants, joined, left } = mergeRoster(store.get('participants'), status.participants, store.get('peerId'));
    const pinned = store.get('pinned');
    store.set({
      participants,
      title: status.title || store.get('title'),
      isHost: Boolean(status.isHost),
      hostPeerId: status.hostPeerId || '',
      pinned: pinned && pinned !== SELF && !participants[pinned] ? null : pinned,
    });
    const notice = hostChangeNotice(wasHost, Boolean(status.isHost));
    if (notice && this.#rosterLoaded) {
      this.#notify.message(notice, { kind: 'success' });
      activity.system(notice);
    }
    if (this.#rosterLoaded) joined.forEach((p) => activity.system(`${p.name} joined`));
    left.forEach((p) => {
      activity.system(`${p.name} left`);
      this.forget(p.peerId);
    });
    this.#rosterLoaded = true;
    this.#redial(Object.keys(participants));
  }

  /** Drop everything about a peer (left, or removed by us). */
  forget(peerId) {
    this.#transport.drop(peerId);
    this.#editor.peerGone(peerId);
    this.#unlinkedSince.delete(peerId);
    this.#lastDial.delete(peerId);
    this.#remote.drop(peerId, (state) => ({
      participants: removeParticipant(state.participants, peerId),
      pinned: state.pinned === peerId ? null : state.pinned,
      chatTarget: state.chatTarget === peerId ? '' : state.chatTarget,
    }));
  }

  /** Our full presence, to one peer or everyone. */
  presence() {
    const s = this.#store.state;
    return presenceMessage({ name: s.name, mic: s.mic, cam: s.cam, hand: s.hand, screen: s.screen, editor: s.editorSharing });
  }

  #redial(peerIds) {
    const myId = this.#store.get('peerId');
    const now = Date.now();
    for (const peerId of peerIds) {
      if (this.#transport.isLinked(peerId)) { this.#unlinkedSince.delete(peerId); continue; }
      if (!this.#unlinkedSince.has(peerId)) this.#unlinkedSince.set(peerId, now);
      const mine = myId < peerId || now - this.#unlinkedSince.get(peerId) >= EITHER_SIDE_AFTER_MS;
      if (mine && now - (this.#lastDial.get(peerId) ?? 0) >= RETRY_EVERY_MS) this.#dial(peerId);
    }
  }

  #dial(peerId) {
    this.#lastDial.set(peerId, Date.now());
    this.#transport.connect(peerId);
  }

  #linkOpened(peerId) {
    this.#store.set((state) => ({ participants: patchParticipant(state.participants, peerId, { connected: true }) }));
    this.#transport.send(peerId, this.presence());
    this.#editor.sendFullTo(peerId);
  }

  #linkClosed(peerId) {
    const known = Boolean(this.#store.get('participants')[peerId]);
    this.#remote.drop(peerId, known
      ? (state) => ({ participants: patchParticipant(state.participants, peerId, { connected: false, screen: false }) })
      : undefined);
  }

  /**
   * What to do with each validated message type (Command map, not a switch):
   * a new message type adds a parser in protocol.js and a handler here.
   * @type {Readonly<Record<string, (peerId: string, message: any) => void>>}
   */
  #handlers = Object.freeze({
    [MSG.PRESENCE]: (peerId, message) => this.#store.set((state) => (
      { participants: applyPresence(state.participants, peerId, message) })),
    [MSG.ACTIVITY]: (_, message) => this.#activity.ingest([message.event]),
    [MSG.EDITOR]: (peerId, message) => this.#editor.receive(peerId, message),
    [MSG.EDITOR_REQUEST]: (peerId) => this.#editor.sendFullTo(peerId),
    [MSG.FORCE_LEAVE]: (peerId) => this.#hostSignal(peerId, 'removed'),
    [MSG.ENDED]: (peerId) => this.#hostSignal(peerId, 'ended'),
  });

  #message(peerId, data) {
    const message = parseMessage(data, peerId);
    if (message) this.#handlers[message.t]?.(peerId, message);
  }

  /** A host control message is only a hint: report it when it comes from the host we know. */
  #hostSignal(peerId, expected) {
    if (!trustedHostMessage(peerId, this.#store.get('hostPeerId'))) return;
    this.#onHostSignal(peerId, expected);
  }
}
