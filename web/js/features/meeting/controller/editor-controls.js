/**
 * Sharing your workspace editor, and following someone else's.
 *
 * Sharing needs the "workspace.session" extension; without it the control is
 * hidden (see `available`). Following is always possible: it only renders the
 * snapshots a sharer sends into a read-only view inside the dock.
 *
 * A MeetingCall colleague (Mediator) with narrow ports: it claims the
 * PresentationArbiter before sharing (which stops a screen share) and moves
 * to the workspace through an injected navigation port.
 */
import { EditorBroadcaster, EditorFollower } from '../services/editor-share.js';
import { patchParticipant } from '../model/participants.js';
import { editorRequestMessage } from '../model/protocol.js';

export class EditorControls {
  #store;
  #transport;
  #nameOf;
  #presence;
  #activity;
  #arbiter;
  #workspaceSession;
  #navigation;
  #notify;
  #broadcaster = null;
  #follower;

  /**
   * @param {object} deps
   * @param {import('../../../core/store.js').Store} deps.store
   * @param {{send: Function, broadcast: Function}} deps.transport
   * @param {(peerId: string) => string} deps.nameOf
   * @param {() => void} deps.presence  broadcast our presence
   * @param {{system: Function}} deps.activity
   * @param {{claim: (kind: string) => void}} deps.arbiter
   * @param {() => object|null} deps.workspaceSession  the "workspace.session" extension, if installed
   * @param {{currentPath: () => string, go: (path: string) => void}} deps.navigation
   * @param {{message: Function}} deps.notify
   */
  constructor({ store, transport, nameOf, presence, activity, arbiter, workspaceSession, navigation, notify }) {
    this.#store = store;
    this.#transport = transport;
    this.#nameOf = nameOf;
    this.#presence = presence;
    this.#activity = activity;
    this.#arbiter = arbiter;
    this.#workspaceSession = workspaceSession;
    this.#navigation = navigation;
    this.#notify = notify;
    this.#follower = new EditorFollower((peerId, message) => transport.send(peerId, message));
  }

  /** Whether this app can share an editor at all. */
  get available() {
    return Boolean(this.#workspaceSession());
  }

  /** The followed snapshot ({fileName, language, content, cursor, scroll}) or null. */
  get view() {
    return this.#follower.view;
  }

  /** The file you are sharing (for your banner). */
  get sharedFile() {
    return this.#broadcaster?.fileName ?? '';
  }

  toggleShare() {
    if (this.#store.get('editorSharing')) this.stopShare();
    else this.startShare();
  }

  startShare() {
    const session = this.#workspaceSession();
    if (!session || this.#store.get('phase') !== 'live') return;
    this.#arbiter.claim('editor');
    const transport = this.#transport;
    this.#broadcaster = new EditorBroadcaster(session, (peerId, message) => {
      if (peerId) transport.send(peerId, message); else transport.broadcast(message);
    });
    this.#broadcaster.start();
    this.#store.set({ editorSharing: true });
    this.#presence();
    this.#activity.system('You started sharing your editor');
    this.#notify.message(session.snapshot() ? 'Sharing your editor. Participants follow it read-only.'
      : 'Sharing your editor. Open a file in the workspace to show it.', { kind: 'success' });
    if (!this.#navigation.currentPath().startsWith('/workspace')) this.#navigation.go('/workspace');
    this.#store.set({ mini: true });
  }

  stopShare({ quiet = false } = {}) {
    if (!this.#broadcaster) return;
    this.#broadcaster.stop();
    this.#broadcaster = null;
    this.#store.set({ editorSharing: false });
    this.#presence();
    if (!quiet) this.#activity.system('You stopped sharing your editor');
  }

  /** A late joiner connected, or a viewer asked for the full file. */
  sendFullTo(peerId) {
    this.#broadcaster?.sendFull(peerId);
  }

  /** An editor message arrived from a peer. */
  receive(peerId, message) {
    const change = this.#follower.receive(peerId, message);
    if (change) this.#apply(change, peerId);
  }

  /** A peer left: stop following them. */
  peerGone(peerId) {
    const change = this.#follower.peerGone(peerId);
    if (change) this.#apply(change, peerId);
  }

  /** Follow the current sharer again (and catch up on their file). */
  follow() {
    const store = this.#store;
    const sharer = store.get('follow').sharer;
    if (!sharer) return;
    store.set({ follow: { sharer, muted: false }, mini: false });
    this.#transport.send(sharer, editorRequestMessage());
  }

  /** Stop following (the share continues; you can follow again). */
  unfollow() {
    const store = this.#store;
    store.set({ follow: { ...store.get('follow'), muted: true } });
  }

  dispose() {
    this.stopShare({ quiet: true });
    this.#follower.reset();
  }

  #apply(change, peerId) {
    const store = this.#store;
    if (change === 'started') {
      const name = this.#nameOf(peerId);
      store.set((state) => ({
        follow: { sharer: peerId, muted: false },
        followVersion: state.followVersion + 1,
        participants: patchParticipant(state.participants, peerId, { editor: true }),
        pinned: null,
        mini: false,
      }));
      this.#notify.message(`${name} is sharing their editor`, { timeout: 3000 });
      this.#activity.system(`${name} started sharing their editor`);
    } else if (change === 'updated') {
      store.set((state) => ({ followVersion: state.followVersion + 1 }));
    } else if (change === 'stopped') {
      const participants = store.get('participants');
      store.set((state) => ({
        follow: { sharer: '', muted: false },
        followVersion: state.followVersion + 1,
        participants: participants[peerId] ? patchParticipant(participants, peerId, { editor: false }) : participants,
      }));
      if (participants[peerId]) this.#activity.system(`${this.#nameOf(peerId)} stopped sharing their editor`);
    }
  }
}
