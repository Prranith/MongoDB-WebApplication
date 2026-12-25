/**
 * The app-wide meeting holder: at most one call at a time, rendered in the
 * dock, independent of the page being shown. Pages (lobby, forms, pre-join)
 * ask it to join; route changes minimise or restore the dock; reloads resume.
 *
 * Calls and docks come from injected factories (Factory Method), built by the
 * feature's composition root, so this controller depends on no view and no
 * infrastructure, and storage and navigation arrive as ports.
 */
import { EventBus } from '../../../core/events.js';
import { roomIdFromText } from '../model/room-id.js';

export class MeetingService {
  #createCall;
  #createDock;
  #storage;
  #navigation;
  #call = null;
  #dock = null;
  #intent = null;
  changes = new EventBus();

  /**
   * @param {object} deps
   * @param {(options: {roomId: string, name: string, peerId?: string}) => import('./meeting-call.js').MeetingCall} deps.createCall
   * @param {(call: import('./meeting-call.js').MeetingCall, options: {onDismiss: () => void}) => {destroy: () => void}} deps.createDock
   * @param {Pick<import('../services/call-storage.js').CallStorage, 'activeCall'|'forgetActiveCall'>} deps.storage
   * @param {{currentPath: () => string, go: (path: string) => void}} deps.navigation
   */
  constructor({ createCall, createDock, storage, navigation }) {
    this.#createCall = createCall;
    this.#createDock = createDock;
    this.#storage = storage;
    this.#navigation = navigation;
  }

  /** The call that is joining or live, or null. */
  get current() {
    const phase = this.#call?.store.get('phase');
    return phase === 'joining' || phase === 'live' ? this.#call : null;
  }

  /** Whether the current call is this room. */
  isIn(roomId) {
    return this.current?.roomId === roomId;
  }

  /** Remember that the next visit to /meetings/<roomId> should join at once (from the create/join forms). */
  setIntent(roomId, name) {
    this.#intent = { roomId, name };
  }

  /** Take the pending join intent for this room, if any. */
  takeIntent(roomId) {
    const intent = this.#intent?.roomId === roomId ? this.#intent : null;
    this.#intent = null;
    return intent;
  }

  /**
   * Join a meeting in the dock. Rejects with the server's error when the room
   * cannot be joined (the dock is removed again).
   * @param {{roomId: string, name: string, peerId?: string}} options
   */
  async join({ roomId, name, peerId }) {
    if (this.isIn(roomId)) { this.restore(); return this.#call; }
    if (this.current) throw new Error('You are already in another meeting. Leave it first.');
    this.#closeDock();
    const call = this.#createCall({ roomId, name, peerId });
    this.#call = call;
    this.#dock = this.#createDock(call, { onDismiss: () => this.#dismiss() });
    call.store.watch(['phase'], ({ phase, exit }) => {
      if (phase === 'ended' && !exit && this.#call === call) this.#closeDock();
      this.changes.emit('changed');
    });
    this.changes.emit('changed');
    try {
      await call.start();
    } catch (error) {
      if (this.#call === call) this.#closeDock();
      throw error;
    }
    return call;
  }

  /** Rejoin the call this tab was in before a reload. */
  async resume() {
    const saved = this.#storage.activeCall();
    if (!saved || this.current) return;
    // Opening a different meeting's page or invite wins over resuming.
    const opened = this.#navigation.currentPath().match(/^\/(?:meetings|j)\/([^/]+)/)?.[1];
    if (opened && !['new', 'join'].includes(opened) && roomIdFromText(`/j/${opened}`) !== saved.roomId) return;
    try {
      await this.join({ roomId: saved.roomId, name: saved.name, peerId: saved.peerId });
      if (!this.#navigation.currentPath().startsWith(`/meetings/${saved.roomId}`)) this.minimize();
    } catch {
      this.#storage.forgetActiveCall();
    }
  }

  restore() {
    this.#call?.store.set({ mini: false });
  }

  minimize() {
    if (this.current) this.#call.store.set({ mini: true, panel: null });
  }

  /** The page shown changed: keep the call, minimised unless it is the meeting's own page. */
  onRoute(path) {
    const call = this.current;
    if (!call || call.store.get('phase') !== 'live') return;
    if (path === `/meetings/${call.roomId}`) this.restore();
    else if (!call.store.get('mini')) this.minimize();
  }

  /** The page is unloading. */
  unload() {
    this.current?.unload();
  }

  /** The page came back from the back/forward cache: its call was torn down on the way out. */
  revived() {
    this.current?.finish('left');
  }

  #dismiss() {
    this.#closeDock();
    if (this.#navigation.currentPath().startsWith('/meetings')) this.#navigation.go('/meetings');
  }

  #closeDock() {
    this.#dock?.destroy();
    this.#dock = null;
    if (this.#call && !this.current) this.#call = null;
    this.changes.emit('changed');
  }
}
