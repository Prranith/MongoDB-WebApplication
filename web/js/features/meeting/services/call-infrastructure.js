/**
 * Abstract Factory for everything a MeetingCall needs from the outside world:
 * the server session, camera/microphone, talking levels, the WebRTC mesh and
 * the PeerJS loader. MeetingCall receives this object instead of constructing
 * infrastructure itself, so its lifecycle can be driven by fakes in tests.
 */
import { AudioLevels } from './audio-levels.js';
import { LocalMedia } from './local-media.js';
import { PeerMesh } from './peer-mesh.js';
import { loadPeerJs, newPeerId } from './peer-loader.js';
import { RoomSession } from './room-session.js';

/**
 * @typedef {object} CallInfrastructure
 * @property {(opts: {roomId: string, peerId: string, getName: () => string}) => RoomSession} session
 * @property {(opts: {onTrack: Function, onDeviceLost: Function}) => LocalMedia} media
 * @property {(onChange: (peerId: string, talking: boolean) => void) => AudioLevels} levels
 * @property {(opts: {Peer: Function, peerId: string, getStream: Function, getName: Function}) => PeerMesh} mesh
 * @property {() => Promise<Function>} loadPeer
 * @property {() => string} newPeerId
 * @property {(roomId: string, peerId: string) => Promise<object>} status
 */

/**
 * @param {object} meetingsApi  ctx.api.meetings
 * @returns {CallInfrastructure}
 */
export function createCallInfrastructure(meetingsApi) {
  return Object.freeze({
    session: (opts) => new RoomSession({ api: meetingsApi, ...opts }),
    media: (opts) => new LocalMedia(opts),
    levels: (onChange) => new AudioLevels(onChange),
    mesh: (opts) => new PeerMesh(opts),
    loadPeer: () => loadPeerJs(),
    newPeerId: () => newPeerId(),
    status: (roomId, peerId) => meetingsApi.status(roomId, peerId),
  });
}
