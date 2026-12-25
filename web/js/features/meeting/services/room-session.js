/**
 * The meeting room on the server, seen from one participant: join, presence
 * heartbeats, status and activity polling, leave/remove/end.
 *
 * The server is the source of truth for membership: the status poll notices
 * when the room ended or this participant was removed, even if every
 * peer-to-peer message was lost.
 *
 * Events: status (StatusOut), activity (EventOut[]), ended, removed,
 * connection {ok} (after repeated network failures / on recovery).
 */
import { EventBus } from '../../../core/events.js';

export const STATUS_EVERY_MS = 4000;
export const HEARTBEAT_EVERY_MS = 15_000;
export const ACTIVITY_EVERY_MS = 3000;
const HISTORY_PAGES = 5;
const LEAVE_TIMEOUT_MS = 3000;

/** @param {*} error */
const isGone = (error) => error?.status === 404;
const isNotMember = (error) => error?.status === 403 && ['NOT_A_PARTICIPANT', 'PEER_NOT_OWNED'].includes(error.code);
const isNetwork = (error) => error?.status === 0 || error?.status >= 500;

export class RoomSession {
  #api;
  #events = new EventBus();
  #since = '';
  #timers = new Set();
  #running = false;
  #lastHeartbeat = 0;
  #failures = 0;
  #offline = false;

  /**
   * @param {object} options
   * @param {import('../../../api/meetings.js').MeetingsApi} options.api
   * @param {string} options.roomId
   * @param {string} options.peerId
   * @param {() => string} options.getName  current display name (sent with heartbeats)
   */
  constructor({ api, roomId, peerId, getName }) {
    this.#api = api;
    this.roomId = roomId;
    this.peerId = peerId;
    this.getName = getName;
  }

  on(type, handler) {
    return this.#events.on(type, handler);
  }

  /** Join (or re-join with the same peer). */
  async join() {
    const result = await this.#api.join(this.roomId, { peerId: this.peerId, displayName: this.getName() });
    this.#lastHeartbeat = Date.now();
    return result;
  }

  /** Earlier activity, oldest first; later polls continue after it. */
  async loadHistory() {
    const items = [];
    let since;
    for (let page = 0; page < HISTORY_PAGES; page += 1) {
      const result = await this.#api.events(this.roomId, { peerId: this.peerId, since, limit: 100 });
      items.push(...(result.items ?? []));
      if (!result.nextCursor) break;
      since = result.nextCursor;
    }
    if (items.length) this.#since = items[items.length - 1].id;
    return items;
  }

  /** Current peer ids to dial (everyone but me). */
  async peers() {
    return (await this.#api.peers(this.roomId, this.peerId)).peerIds ?? [];
  }

  /** Start the status/heartbeat and activity loops. */
  start() {
    if (this.#running) return;
    this.#running = true;
    this.#schedule(() => this.#pollStatus(), STATUS_EVERY_MS);
    this.#schedule(() => this.#pollActivity(), ACTIVITY_EVERY_MS);
  }

  stop() {
    this.#running = false;
    this.#timers.forEach(clearTimeout);
    this.#timers.clear();
  }

  /** Ask the server where this participant stands: 'member' | 'removed' | 'ended' | 'unknown'. */
  async standing() {
    try {
      const status = await this.#api.status(this.roomId, this.peerId);
      return status.isMember ? 'member' : 'removed';
    } catch (error) {
      return isGone(error) ? 'ended' : 'unknown';
    }
  }

  /** Record chat / reaction / participant activity. @returns {Promise<object>} the stored event */
  post(type, payload) {
    return this.#api.sendEvent(this.roomId, { peerId: this.peerId, type, payload });
  }

  remove(targetPeerId) {
    return this.#api.remove(this.roomId, targetPeerId, this.peerId);
  }

  end() {
    return this.#api.end(this.roomId, this.peerId);
  }

  /** Leave, waiting at most a few seconds (the call is torn down either way). */
  async leave() {
    this.stop();
    await Promise.race([
      this.#api.leave(this.roomId, this.peerId).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, LEAVE_TIMEOUT_MS)),
    ]);
  }

  /** Best-effort leave while the page unloads. */
  leaveOnUnload() {
    this.stop();
    this.#api.leaveOnUnload(this.roomId, this.peerId);
  }

  #schedule(task, delay) {
    if (!this.#running) return;
    const timer = setTimeout(async () => {
      this.#timers.delete(timer);
      if (!this.#running) return;
      const next = await task();
      this.#schedule(task, next ?? delay);
    }, delay);
    this.#timers.add(timer);
  }

  async #pollStatus() {
    try {
      const status = await this.#api.status(this.roomId, this.peerId);
      this.#recovered();
      if (!this.#running) return undefined;
      if (!status.isMember) { this.#finish('removed'); return undefined; }
      this.#events.emit('status', status);
      if (Date.now() - this.#lastHeartbeat >= HEARTBEAT_EVERY_MS) await this.#heartbeat();
    } catch (error) {
      this.#failed(error);
    }
    return undefined;
  }

  async #heartbeat() {
    try {
      await this.join();
    } catch (error) {
      if (isGone(error)) this.#finish('ended');
    }
  }

  async #pollActivity() {
    try {
      const result = await this.#api.events(this.roomId, { peerId: this.peerId, since: this.#since || undefined, limit: 200 });
      const items = result.items ?? [];
      if (items.length) {
        this.#since = items[items.length - 1].id;
        this.#events.emit('activity', items);
      }
      return result.nextCursor ? 250 : undefined;
    } catch (error) {
      if (isNotMember(error)) this.#finish('removed');
      else this.#failed(error);
      return undefined;
    }
  }

  #failed(error) {
    if (isGone(error)) { this.#finish('ended'); return; }
    if (!isNetwork(error)) return;
    this.#failures += 1;
    if (this.#failures >= 2 && !this.#offline) {
      this.#offline = true;
      this.#events.emit('connection', { ok: false });
    }
  }

  #recovered() {
    this.#failures = 0;
    if (!this.#offline) return;
    this.#offline = false;
    this.#events.emit('connection', { ok: true });
  }

  #finish(outcome) {
    if (!this.#running) return;
    this.stop();
    this.#events.emit(outcome);
  }
}
