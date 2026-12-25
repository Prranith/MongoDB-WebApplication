/**
 * The PeerJS signalling connection (an Adapter over the Peer object): opens
 * our peer id on the calling server, reconnects with back-off when the
 * server drops us, and reports what happens to its listener (the PeerMesh,
 * which mediates between this channel and the per-peer links).
 *
 * Listener: call(mediaConnection), connection(dataConnection), open(),
 * reconnected(), disconnected(), peerUnavailable(peerId).
 */
import { ICE_SERVERS } from './peer-loader.js';

const OPEN_TIMEOUT_MS = 15_000;
const RECONNECT_FIRST_MS = 1000;
const RECONNECT_MAX_MS = 15_000;

export class SignallingChannel {
  #Peer;
  #myId;
  #listener;
  #peer = null;
  #destroyed = false;
  #reconnectTimer = null;

  /**
   * @param {object} options
   * @param {Function} options.Peer      the PeerJS constructor
   * @param {string} options.peerId
   * @param {object} options.listener    see the module comment
   */
  constructor({ Peer, peerId, listener }) {
    this.#Peer = Peer;
    this.#myId = peerId;
    this.#listener = listener;
  }

  get peerId() {
    return this.#myId;
  }

  /** Whether the channel exists (it may be reconnecting). */
  get exists() {
    return Boolean(this.#peer);
  }

  /** Whether new connections can be dialled now. */
  get connected() {
    return Boolean(this.#peer && !this.#peer.destroyed && !this.#peer.disconnected);
  }

  /** Register with the signalling server. Resolves once reachable. */
  open() {
    const peer = new this.#Peer(this.#myId, { debug: 0, config: { iceServers: ICE_SERVERS } });
    this.#peer = peer;
    peer.on('call', (call) => this.#listener.call(call));
    peer.on('connection', (connection) => this.#listener.connection(connection));
    peer.on('disconnected', () => this.#onLost());
    peer.on('error', (error) => this.#onError(error));
    return new Promise((resolve, reject) => {
      let opened = false;
      const timer = setTimeout(() => reject(new Error('Could not reach the calling server. Check your connection and try again.')), OPEN_TIMEOUT_MS);
      peer.on('open', () => {
        if (opened) { this.#listener.reconnected(); return; }
        opened = true;
        clearTimeout(timer);
        this.#listener.open();
        resolve();
      });
      peer.on('error', (error) => {
        if (opened) return;
        clearTimeout(timer);
        reject(error?.type === 'unavailable-id' ? Object.assign(new Error('This call id is still in use. Try again in a moment.'), { code: 'PEER_ID_TAKEN' }) : error);
      });
    });
  }

  /** Start a media call; null when the channel is gone. */
  call(peerId, stream, metadata) {
    return this.#peer?.call(peerId, stream, { metadata }) ?? null;
  }

  /** Open a data connection; null when the channel is gone. */
  connect(peerId, options) {
    return this.#peer?.connect(peerId, options) ?? null;
  }

  /** Leave the signalling server for good. */
  destroy() {
    this.#destroyed = true;
    clearTimeout(this.#reconnectTimer);
    try { this.#peer?.destroy(); } catch { /* ignore */ }
    this.#peer = null;
  }

  #onLost() {
    if (this.#destroyed) return;
    this.#listener.disconnected();
    const retry = (delay) => {
      this.#reconnectTimer = setTimeout(() => {
        if (this.#destroyed || !this.#peer || this.#peer.destroyed || !this.#peer.disconnected) return;
        try { this.#peer.reconnect(); } catch { /* try again below */ }
        retry(Math.min(delay * 2, RECONNECT_MAX_MS));
      }, delay);
    };
    retry(RECONNECT_FIRST_MS);
  }

  #onError(error) {
    if (error?.type !== 'peer-unavailable') return;
    const peerId = String(error.message ?? '').match(/peer-[0-9a-f]+/i)?.[0];
    if (peerId) this.#listener.peerUnavailable(peerId);
  }
}
