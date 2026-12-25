/**
 * Full-mesh WebRTC links between meeting participants, over PeerJS.
 *
 * The PeerMesh is the Mediator between the signalling channel (incoming calls
 * and connections, reconnects) and the per-peer links (connection lifecycle):
 * it decides whom to dial, which of two crossing connections to keep, when to
 * present the screen to a peer, and when a peer is gone, and it is the single
 * Observer subject the call subscribes to.
 *
 * When both sides dial each other at the same moment ("glare"), both keep the
 * connection started by the smaller peer id, so they always agree without
 * talking about it.
 *
 * Events (payloads are objects): open, reconnected, disconnected,
 * link-open {peerId}, data {peerId, data}, stream {peerId, stream|null},
 * screen {peerId, stream|null}, link-closed {peerId}.
 */
import { EventBus } from '../../../core/events.js';
import { PeerLink, safeClose } from './peer-link.js';
import { SignallingChannel } from './signalling-channel.js';

const CAMERA = 'camera';
const SCREEN = 'screen';
const DATA_KIND = 'codeleaf-meeting';

/** Glare rule: when both sides dialled, keep the connection started by the smaller peer id. */
export const keepsIncoming = (remoteId, myId) => remoteId < myId;

export class PeerMesh {
  #signalling;
  #myId;
  #getStream;
  #getName;
  #events = new EventBus();
  #links = new Map();
  #hooks;
  #screen = null;
  #destroyed = false;

  /**
   * @param {object} options
   * @param {Function} options.Peer             the PeerJS constructor
   * @param {string} options.peerId
   * @param {() => MediaStream} options.getStream  outgoing camera/mic stream
   * @param {() => string} options.getName
   */
  constructor({ Peer, peerId, getStream, getName }) {
    this.#myId = peerId;
    this.#getStream = getStream;
    this.#getName = getName;
    this.#hooks = {
      emit: (type, payload) => this.#events.emit(type, payload),
      dataOpen: (link) => this.#onLinkOpen(link),
      idle: (link) => this.#closeIfIdle(link),
    };
    this.#signalling = new SignallingChannel({
      Peer,
      peerId,
      listener: {
        call: (call) => this.#onIncomingCall(call),
        connection: (connection) => this.#onIncomingData(connection),
        open: () => this.#events.emit('open'),
        reconnected: () => this.#events.emit('reconnected'),
        disconnected: () => this.#events.emit('disconnected'),
        peerUnavailable: (remoteId) => this.drop(remoteId),
      },
    });
  }

  /** Subscribe; returns an unsubscribe function. */
  on(type, handler) {
    return this.#events.on(type, handler);
  }

  /** Register with the signalling server. Resolves once reachable. */
  open() {
    return this.#signalling.open();
  }

  /** Whether a camera call or data connection to this peer is alive or being set up. */
  isLinked(peerId) {
    return Boolean(this.#links.get(peerId)?.linked);
  }

  /** Dial a peer (camera call and data connection), unless already linked. */
  connect(peerId) {
    if (!this.#signalling.connected || peerId === this.#myId) return;
    const link = this.#link(peerId);
    if (!link.callAlive) {
      const call = this.#signalling.call(peerId, this.#getStream(), { kind: CAMERA, name: this.#getName() });
      if (call) link.adoptCall(call);
    }
    if (!link.dataAlive) {
      const connection = this.#signalling.connect(peerId, { reliable: true, metadata: { kind: DATA_KIND, v: 2 } });
      if (connection) link.adoptData(connection);
    }
  }

  /** Send a data message to one peer (dropped when the channel is not open). */
  send(peerId, message) {
    return this.#links.get(peerId)?.send(message) ?? false;
  }

  /** Send a data message to every connected peer. */
  broadcast(message) {
    for (const peerId of this.#links.keys()) this.send(peerId, message);
  }

  /**
   * Swap the outgoing track of a kind on every call. Peers whose call has no
   * sender of that kind get a replacement ("upgrade") call with the full stream.
   */
  replaceTrack(kind, track) {
    for (const link of this.#links.values()) {
      if (link.replaceTrack(kind, track) && track) this.#upgradeCall(link);
    }
  }

  /** Present a screen to everyone on a dedicated one-way call per peer. */
  startScreen(stream) {
    this.#screen = stream;
    for (const link of this.#links.values()) this.#openScreen(link);
  }

  stopScreen() {
    this.#screen = null;
    for (const link of this.#links.values()) link.stopPresenting();
  }

  /** Close everything with one peer. */
  drop(peerId) {
    const link = this.#links.get(peerId);
    if (!link) return;
    this.#links.delete(peerId);
    link.closeAll();
    this.#events.emit('stream', { peerId, stream: null });
    this.#events.emit('screen', { peerId, stream: null });
    this.#events.emit('link-closed', { peerId });
  }

  /** Close every connection and leave the signalling server. */
  destroy() {
    this.#destroyed = true;
    for (const peerId of [...this.#links.keys()]) this.drop(peerId);
    this.#signalling.destroy();
    this.#screen = null;
  }

  #link(peerId) {
    let link = this.#links.get(peerId);
    if (!link) {
      link = new PeerLink(peerId, this.#hooks);
      this.#links.set(peerId, link);
    }
    return link;
  }

  #upgradeCall(link) {
    const call = this.#signalling.call(link.peerId, this.#getStream(), { kind: CAMERA, name: this.#getName(), upgrade: true });
    if (call) link.upgradeTo(call);
  }

  #openScreen(link) {
    if (!this.#screen || !this.#signalling.exists || link.screenOut) return;
    const call = this.#signalling.call(link.peerId, this.#screen, { kind: SCREEN, name: this.#getName() });
    if (call) link.presentOn(call);
  }

  #onLinkOpen(link) {
    if (this.#screen) this.#openScreen(link);
    this.#events.emit('link-open', { peerId: link.peerId });
  }

  #onIncomingCall(call) {
    if (this.#destroyed) { safeClose(call); return; }
    const link = this.#link(call.peer);
    if (call.metadata?.kind === SCREEN) {
      link.acceptScreen(call);
      return;
    }
    if (link.callAlive && call.metadata?.upgrade !== true && !keepsIncoming(call.peer, this.#myId)) {
      safeClose(call);
      return;
    }
    link.releaseCall();
    call.answer(this.#getStream());
    link.adoptCall(call);
  }

  #onIncomingData(connection) {
    if (this.#destroyed || connection.metadata?.kind !== DATA_KIND) { safeClose(connection); return; }
    const link = this.#link(connection.peer);
    if (link.dataAlive && !keepsIncoming(connection.peer, this.#myId)) { safeClose(connection); return; }
    link.releaseData();
    link.adoptData(connection);
  }

  #closeIfIdle(link) {
    if (!link.idle || this.#links.get(link.peerId) !== link) return;
    this.drop(link.peerId);
  }
}
