/**
 * The read-only face of a MeetingCall that the dock views render from.
 *
 * Facade + Interface Segregation: views read state, watch keys and look up
 * streams here, and change things only through the dock commands. They never
 * see the call's mesh, session, media or colleagues.
 */

/**
 * A store view that can be read and watched but not written.
 * @param {import('../../../core/store.js').Store} store
 */
export function readOnlyStore(store) {
  return Object.freeze({
    get: (key) => store.get(key),
    get state() { return store.state; },
    watch: (keys, handler) => store.watch(keys, handler),
  });
}

/**
 * @param {object} sources  what the call exposes to its views (getters, so nothing private leaks)
 * @param {import('../../../core/store.js').Store} sources.store
 * @param {import('../../../core/events.js').EventBus} sources.events
 * @param {(peerId: string) => string} sources.nameOf
 * @param {import('../services/remote-media.js').RemoteMediaRegistry} sources.remote
 * @param {() => MediaStream|null} sources.localStream
 * @param {() => MediaStream|null} sources.localScreen
 * @param {() => {view: object|null, sharedFile: string, available: boolean}} sources.editor
 * @param {() => object[]} sources.chatEntries
 */
export function createCallReadModel({ store, events, nameOf, remote, localStream, localScreen, editor, chatEntries }) {
  return Object.freeze({
    store: readOnlyStore(store),
    /** Subscribe to one-off happenings (reaction bursts); returns an unsubscribe function. */
    events: Object.freeze({ on: (type, handler) => events.on(type, handler) }),
    nameOf,
    localStream,
    localScreen,
    cameraOf: (peerId) => remote.cameraOf(peerId),
    screenOf: (peerId) => remote.screenOf(peerId),
    hasScreen: (peerId) => remote.hasScreen(peerId),
    cameras: () => remote.cameras(),
    followView: () => editor().view,
    sharedFile: () => editor().sharedFile,
    editorAvailable: () => editor().available,
    chatEntries,
  });
}
