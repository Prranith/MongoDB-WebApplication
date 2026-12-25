/**
 * Client for the meeting service (/api/v1/meetings). All calls need sign-in.
 * Shapes follow codeleaf/services/meeting/api/schemas.py.
 */
import { normalizeRoomId } from '../contracts/room-ids.js';

const base = (roomId) => `/api/v1/meetings/${encodeURIComponent(normalizeRoomId(roomId))}`;
const participant = (roomId, peerId) => `${base(roomId)}/participants/${encodeURIComponent(peerId)}`;

export class MeetingsApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /** Hold a meeting number to share before creating: 201 {roomId, display, token, expiresAt}. */
  reserve() {
    return this.#http.post('/api/v1/meetings/reservations', {});
  }

  /**
   * Create a meeting (uses the reserved number while the reservation is valid).
   * @returns {Promise<{roomId: string, display: string, title: string, createdAt: string}>}
   */
  create({ title, roomId, reservationToken } = {}) {
    return this.#http.post('/api/v1/meetings', { title, roomId, reservationToken });
  }

  /**
   * Status. participants[{peerId, name, isCreator, isHost}] and hostPeerId are
   * filled only when `peerId` is the caller's own participant (isMember).
   * @returns {Promise<{roomId, display, title, participantCount, hostPeerId, isHost, isMember, createdAt, activeAt, participants}>}
   */
  status(roomId, peerId) {
    return this.#http.get(base(roomId), { query: { peerId } });
  }

  /**
   * Join, or heartbeat when called again with the same peer.
   * @returns {Promise<{roomId, title, participantCount, hostPeerId, isHost, isCreator}>}
   */
  join(roomId, { peerId, displayName }) {
    return this.#http.post(`${base(roomId)}/participants`, { peerId, displayName });
  }

  /** Leave with the caller's own peer. Idempotent (204). */
  leave(roomId, peerId) {
    return this.#http.delete(participant(roomId, peerId));
  }

  /** Host removes another participant (204). */
  remove(roomId, targetPeerId, actorPeerId) {
    return this.#http.delete(participant(roomId, targetPeerId), { query: { actorPeerId } });
  }

  /** Host ends the meeting for everyone (204). */
  end(roomId, peerId) {
    return this.#http.post(`${base(roomId)}/end`, { peerId });
  }

  /**
   * Record activity: 'chat' {text, targetPeerId?} | 'reaction' {emoji} | 'participant' {action, detail?}.
   * @returns {Promise<{id, type, peerId, senderName, createdAt, payload}>} 201
   */
  sendEvent(roomId, { peerId, type, payload }) {
    return this.#http.post(`${base(roomId)}/events`, { peerId, type, payload });
  }

  /**
   * Activity after `since` (an event id or ISO time), oldest first.
   * @returns {Promise<{items: object[], nextCursor: string|null}>} nextCursor: pass as `since` for the next page
   */
  events(roomId, { peerId, since, type, limit } = {}) {
    return this.#http.get(`${base(roomId)}/events`, { query: { peerId, since, type, limit } });
  }

  /** @returns {Promise<{peerIds: string[], count: number}>} everyone to connect to but the caller */
  peers(roomId, peerId) {
    return this.#http.get(`${base(roomId)}/peers`, { query: { peerId } });
  }

  /**
   * Best-effort leave while the page unloads: a keepalive request outlives the
   * page (sendBeacon cannot send DELETE). Errors are ignored.
   */
  leaveOnUnload(roomId, peerId) {
    this.#http.delete(participant(roomId, peerId), { keepalive: true }).catch(() => {});
  }
}
