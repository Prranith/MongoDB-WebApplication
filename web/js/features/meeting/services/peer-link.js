/**
 * One remote peer's connections and their lifecycle: at most one camera
 * call, one data connection, one outgoing and one incoming screen call.
 * Every handler checks that the connection it belongs to is still the
 * current one, so closing a replaced connection never tears down the live
 * one. A link reports to its mediator (the PeerMesh) through hooks and never
 * dials anyone itself.
 *
 * Hooks: emit(type, payload), dataOpen(link), idle(link).
 */

/** How long a connection that is still being set up counts as alive. */
export const PENDING_GRACE_MS = 15_000;

const CAMERA_BITRATE = 2_500_000;
const SCREEN_BITRATE = 4_500_000;
const AUDIO_BITRATE = 96_000;

/** Whether a connection is open or was started recently enough to still be connecting. */
export const isAlive = (connection, since, now = Date.now()) => Boolean(connection && (connection.open || now - since < PENDING_GRACE_MS));

export const safeClose = (connection) => { try { connection?.close(); } catch { /* already closed */ } };

/** Raise encoder bitrates once the connection is up (WebRTC defaults are timid). */
export function boostBitrates(call, videoBitrate = CAMERA_BITRATE) {
  const pc = call?.peerConnection;
  if (!pc) return;
  const apply = () => pc.getSenders().forEach((sender) => {
    if (!sender.track) return;
    const params = sender.getParameters();
    if (!params?.encodings?.length) return;
    const video = sender.track.kind === 'video';
    params.encodings = params.encodings.map((encoding) => ({ ...encoding, maxBitrate: video ? videoBitrate : AUDIO_BITRATE }));
    if (video) params.degradationPreference = 'maintain-framerate';
    sender.setParameters(params).catch(() => {});
  });
  if (pc.connectionState === 'connected') apply();
  else pc.addEventListener('connectionstatechange', function once() {
    if (pc.connectionState !== 'connected') return;
    pc.removeEventListener('connectionstatechange', once);
    apply();
  });
}

export class PeerLink {
  peerId;
  call = null;
  callAt = 0;
  data = null;
  dataAt = 0;
  screenOut = null;
  screenIn = null;
  #hooks;

  /**
   * @param {string} peerId
   * @param {{emit: (type: string, payload: object) => void, dataOpen: (link: PeerLink) => void, idle: (link: PeerLink) => void}} hooks
   */
  constructor(peerId, hooks) {
    this.peerId = peerId;
    this.#hooks = hooks;
  }

  get callAlive() {
    return isAlive(this.call, this.callAt);
  }

  get dataAlive() {
    return isAlive(this.data, this.dataAt);
  }

  /** A camera call or data connection is alive or being set up. */
  get linked() {
    return this.callAlive || this.dataAlive;
  }

  /** Nothing left but (maybe) screen calls. */
  get idle() {
    return !this.call && !this.data;
  }

  /** Make `call` this peer's camera call. */
  adoptCall(call) {
    this.call = call;
    this.callAt = Date.now();
    call.on('stream', (stream) => {
      if (this.call !== call) return;
      boostBitrates(call);
      this.#hooks.emit('stream', { peerId: this.peerId, stream });
    });
    const gone = () => {
      if (this.call !== call) return;
      this.call = null;
      this.#hooks.emit('stream', { peerId: this.peerId, stream: null });
      this.#hooks.idle(this);
    };
    call.on('close', gone);
    call.on('error', gone);
    const watchIce = () => {
      const pc = call.peerConnection;
      pc?.addEventListener('iceconnectionstatechange', () => {
        if (['failed', 'closed'].includes(pc.iceConnectionState)) { gone(); safeClose(call); }
      });
    };
    if (call.peerConnection) watchIce(); else queueMicrotask(watchIce);
  }

  /** Replace the camera call with `call`; the old one closes once the new one streams (or after a grace period). */
  upgradeTo(call) {
    const previous = this.call;
    this.adoptCall(call);
    const closePrevious = () => safeClose(previous);
    call.on('stream', closePrevious);
    setTimeout(closePrevious, PENDING_GRACE_MS);
  }

  /** Detach and close the current camera call (an incoming one replaces it). */
  releaseCall() {
    const previous = this.call;
    this.call = null;
    safeClose(previous);
  }

  /** Make `connection` this peer's data channel. */
  adoptData(connection) {
    this.data = connection;
    this.dataAt = Date.now();
    connection.on('open', () => {
      if (this.data === connection) this.#hooks.dataOpen(this);
    });
    connection.on('data', (data) => {
      if (this.data === connection) this.#hooks.emit('data', { peerId: this.peerId, data });
    });
    const gone = () => {
      if (this.data !== connection) return;
      this.data = null;
      this.#hooks.idle(this);
    };
    connection.on('close', gone);
    connection.on('error', gone);
  }

  /** Detach and close the current data connection (an incoming one replaces it). */
  releaseData() {
    const previous = this.data;
    this.data = null;
    safeClose(previous);
  }

  /** Send on the data channel; false when it is not open. */
  send(message) {
    if (!this.data?.open) return false;
    try { this.data.send(message); return true; } catch { return false; }
  }

  /**
   * Swap the outgoing track of a kind on the camera call.
   * @returns {boolean} true when the call has no sender of that kind (it needs an upgrade call)
   */
  replaceTrack(kind, track) {
    const pc = this.call?.peerConnection;
    if (!pc) return false;
    const transceiver = pc.getTransceivers().find((t) => t.receiver?.track?.kind === kind);
    if (!transceiver) return true;
    transceiver.sender.replaceTrack(track).catch(() => {});
    return false;
  }

  /** Our screen goes to this peer on `call`. */
  presentOn(call) {
    this.screenOut = call;
    boostBitrates(call, SCREEN_BITRATE);
    const gone = () => { if (this.screenOut === call) this.screenOut = null; };
    call.on('close', gone);
    call.on('error', gone);
  }

  stopPresenting() {
    const call = this.screenOut;
    this.screenOut = null;
    safeClose(call);
  }

  /** Answer this peer's screen call (receive only). */
  acceptScreen(call) {
    const previous = this.screenIn;
    this.screenIn = call;
    safeClose(previous);
    call.answer(new MediaStream());
    call.on('stream', (stream) => {
      if (this.screenIn === call) this.#hooks.emit('screen', { peerId: this.peerId, stream });
    });
    const gone = () => {
      if (this.screenIn !== call) return;
      this.screenIn = null;
      this.#hooks.emit('screen', { peerId: this.peerId, stream: null });
    };
    call.on('close', gone);
    call.on('error', gone);
  }

  /** Close every connection with this peer (handlers see they are no longer current). */
  closeAll() {
    const { call, data, screenOut, screenIn } = this;
    Object.assign(this, { call: null, data: null, screenOut: null, screenIn: null });
    [call, data, screenOut, screenIn].forEach(safeClose);
  }
}
