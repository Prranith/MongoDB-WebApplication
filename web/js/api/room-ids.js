/**
 * Client for the shared room-number registry (/api/v1/room-ids).
 *
 * The pure room-number rules live in ../contracts/room-ids.js (a value object
 * mirroring codeleaf/contracts/room_ids.py); they are re-exported here so
 * existing imports keep working.
 */
import { normalizeRoomId } from '../contracts/room-ids.js';

export { normalizeRoomId, isValidRoomId, formatRoomId, inviteUrl } from '../contracts/room-ids.js';

export class RoomIdsApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * Reserve a number for a create form (signed in): 201 {roomId, display, token, kind, expiresAt}.
   * @param {'exam'|'meeting'} kind
   * @param {{onProgress?: (event: object) => void, signal?: AbortSignal}} [options]
   */
  reserve(kind, { onProgress, signal } = {}) {
    return this.#http.post('/api/v1/room-ids', { kind }, { stream: Boolean(onProgress), onProgress, signal });
  }

  /**
   * Public lookup for invite links: {roomId, display, kind: 'exam'|'meeting'|null}.
   * A number nobody owns has kind null; a malformed one is 422 VALIDATION_FAILED.
   * @param {string} roomId
   * @param {{signal?: AbortSignal}} [options]
   */
  lookup(roomId, { signal } = {}) {
    return this.#http.get(`/api/v1/room-ids/${encodeURIComponent(normalizeRoomId(roomId))}`, { signal });
  }
}
