/**
 * Editor sharing over the peer data channels.
 *
 * The sharer reads its workspace editor only through the "workspace.session"
 * extension (snapshot()/subscribe()) and broadcasts throttled snapshots;
 * viewers fold them into a read-only follow view. Nothing here touches the
 * viewer's own workspace.
 */
import { SnapshotEncoder, applySnapshot } from '../model/editor-share.js';
import { editorMessage, editorRequestMessage } from '../model/protocol.js';

const THROTTLE_MS = 120;

export class EditorBroadcaster {
  #session;
  #send;
  #encoder = new SnapshotEncoder();
  #unsubscribe = null;
  #timer = null;

  /**
   * @param {import('../../../core/context.js').WorkspaceSession} session
   * @param {(peerId: string|null, message: object) => void} send  null peerId = everyone
   */
  constructor(session, send) {
    this.#session = session;
    this.#send = send;
  }

  get active() {
    return Boolean(this.#unsubscribe);
  }

  /** The file being shared right now (for the sharer's banner). */
  get fileName() {
    return this.#session.snapshot()?.fileName ?? '';
  }

  start() {
    if (this.active) return;
    this.#encoder.reset();
    this.#unsubscribe = this.#session.subscribe(() => this.#queue());
    this.#send(null, editorMessage('start'));
    this.#push(true, null);
  }

  stop() {
    if (!this.active) return;
    this.#unsubscribe();
    this.#unsubscribe = null;
    clearTimeout(this.#timer);
    this.#timer = null;
    this.#send(null, editorMessage('stop'));
  }

  /** Bring one peer up to date (late joiner, or a viewer that missed content). */
  sendFull(peerId) {
    if (!this.active) return;
    this.#send(peerId, editorMessage('start'));
    this.#push(true, peerId);
  }

  #queue() {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#push(false, null);
    }, THROTTLE_MS);
  }

  #push(full, peerId) {
    const wire = this.#encoder.encode(this.#session.snapshot(), { full });
    if (wire) this.#send(peerId, editorMessage('snapshot', wire));
  }
}

/**
 * The viewer's side: which peer shares, and the latest complete snapshot.
 */
export class EditorFollower {
  #sharer = '';
  #view = null;
  #request;

  /** @param {(peerId: string, message: object) => void} send */
  constructor(send) {
    this.#request = (peerId) => send(peerId, editorRequestMessage());
  }

  get sharer() { return this.#sharer; }
  get view() { return this.#view; }

  /**
   * Handle an editor message from a peer.
   * @returns {'started'|'stopped'|'updated'|null} what changed
   */
  receive(peerId, message) {
    if (message.op === 'start') {
      if (this.#sharer === peerId) return null;
      this.#sharer = peerId;
      this.#view = null;
      return 'started';
    }
    if (message.op === 'stop') return this.#sharer === peerId ? this.#clear() : null;
    if (message.op !== 'snapshot' || !message.snapshot) return null;
    let started = false;
    if (this.#sharer !== peerId) {
      this.#sharer = peerId;
      this.#view = null;
      started = true;
    }
    const { view, needsFull, stale } = applySnapshot(this.#view, message.snapshot);
    if (needsFull) this.#request(peerId);
    if (stale || view === this.#view) return started ? 'started' : null;
    this.#view = view;
    return started ? 'started' : 'updated';
  }

  /** The sharer left the meeting. */
  peerGone(peerId) {
    return this.#sharer === peerId ? this.#clear() : null;
  }

  reset() {
    this.#sharer = '';
    this.#view = null;
  }

  #clear() {
    this.reset();
    return 'stopped';
  }
}
