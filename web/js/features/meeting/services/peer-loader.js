/**
 * PeerJS (WebRTC signalling and peer connections) is loaded from the CDN only
 * when a call starts — the same version the old app used.
 */
import { loadScript } from '../../../core/assets.js';

export const PEERJS_URL = 'https://unpkg.com/peerjs@1.5.2/dist/peerjs.min.js';

export const ICE_SERVERS = Object.freeze([
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
]);

/**
 * @returns {Promise<Function>} the Peer constructor
 */
export async function loadPeerJs() {
  if (typeof globalThis.Peer !== 'function') await loadScript(PEERJS_URL);
  if (typeof globalThis.Peer !== 'function') throw new Error('The calling library could not be loaded. Check your connection and try again.');
  return globalThis.Peer;
}

/** A PeerJS-safe random peer id that also passes the server's peerId rule. */
export function newPeerId() {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `peer-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
