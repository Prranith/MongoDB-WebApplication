/**
 * The narrow ports a MeetingCall hands to its colleagues (Activity,
 * MediaControls, EditorControls, PeerSync) instead of handing them itself.
 *
 * Mediator + Interface Segregation: each colleague receives only the ports it
 * uses. The ports resolve the call's infrastructure lazily through getters,
 * because the mesh, session and media only exist once the call has started.
 */

/**
 * Peer-to-peer messaging and screen tracks over the mesh (no-ops before start / after release).
 * @param {() => import('../services/peer-mesh.js').PeerMesh|null} meshOf
 */
export function createPeerTransport(meshOf) {
  return Object.freeze({
    send: (peerId, message) => meshOf()?.send(peerId, message),
    broadcast: (message) => meshOf()?.broadcast(message),
    isLinked: (peerId) => Boolean(meshOf()?.isLinked(peerId)),
    connect: (peerId) => meshOf()?.connect(peerId),
    drop: (peerId) => meshOf()?.drop(peerId),
    startScreen: (stream) => meshOf()?.startScreen(stream),
    stopScreen: () => meshOf()?.stopScreen(),
  });
}

/**
 * Recording activity and checking our standing on the server.
 * @param {() => import('../services/room-session.js').RoomSession} sessionOf
 */
export function createRoomGateway(sessionOf) {
  return Object.freeze({
    /** @returns {Promise<object>} the stored event */
    post: (type, payload) => sessionOf().post(type, payload),
    /** @returns {Promise<'member'|'removed'|'ended'|'unknown'>} */
    standing: () => sessionOf().standing(),
  });
}

/**
 * The local camera, microphone and screen capture.
 * @param {() => import('../services/local-media.js').LocalMedia|null} mediaOf
 */
export function createLocalDevices(mediaOf) {
  return Object.freeze({
    setMic: (on) => mediaOf().setMic(on),
    setCamera: (on) => mediaOf().setCamera(on),
    captureScreen: () => mediaOf().captureScreen(),
    get micOn() { return mediaOf().micOn; },
    get camOn() { return mediaOf().camOn; },
  });
}
