/**
 * Peer-to-peer data messages between meeting participants (PeerJS data
 * connections). Every message is validated on arrival: a peer is just
 * another browser, so nothing it sends is trusted blindly.
 *
 *   presence      {t, name, mic, cam, hand, screen, editor}   full local state, sent on connect and change
 *   activity      {t, event}                                   a server event (chat/reaction/participant) relayed for speed
 *   editor        {t, op: 'start'|'stop'|'snapshot', snapshot?}
 *   editor-request{t}                                          viewer asks the sharer for a full snapshot
 *   force-leave   {t}                                          host: you were removed (confirmed with the server)
 *   ended         {t}                                          host: meeting ended (confirmed with the server)
 */
import { parseWireSnapshot } from './editor-share.js';

export const MSG = Object.freeze({
  PRESENCE: 'presence',
  ACTIVITY: 'activity',
  EDITOR: 'editor',
  EDITOR_REQUEST: 'editor-request',
  FORCE_LEAVE: 'force-leave',
  ENDED: 'ended',
});

const EVENT_TYPES = new Set(['chat', 'reaction', 'participant']);

/** @returns {object} */
export function presenceMessage({ name, mic, cam, hand, screen, editor }) {
  return { t: MSG.PRESENCE, name, mic: !!mic, cam: !!cam, hand: !!hand, screen: !!screen, editor: !!editor };
}

export const activityMessage = (event) => ({ t: MSG.ACTIVITY, event });
export const editorMessage = (op, snapshot) => (snapshot ? { t: MSG.EDITOR, op, snapshot } : { t: MSG.EDITOR, op });
export const editorRequestMessage = () => ({ t: MSG.EDITOR_REQUEST });
export const forceLeaveMessage = () => ({ t: MSG.FORCE_LEAVE });
export const endedMessage = () => ({ t: MSG.ENDED });

/**
 * Validate a server event relayed by a peer. The relayed event must be the
 * sender's own (peerId matches the connection), so nobody can put words in
 * someone else's mouth.
 */
export function parseRelayedEvent(event, senderPeerId) {
  if (!event || typeof event !== 'object') return null;
  if (typeof event.id !== 'string' || !/^\d{13}-[0-9a-f]{8}$/.test(event.id)) return null;
  if (!EVENT_TYPES.has(event.type) || event.peerId !== senderPeerId) return null;
  if (!event.payload || typeof event.payload !== 'object') return null;
  return {
    id: event.id,
    type: event.type,
    peerId: event.peerId,
    senderName: typeof event.senderName === 'string' ? event.senderName.slice(0, 60) : '',
    createdAt: typeof event.createdAt === 'string' ? event.createdAt : new Date().toISOString(),
    payload: event.payload,
  };
}

const signal = (data) => ({ t: data.t });

/**
 * One validator per message type (a registry, not a switch): adding a message
 * type means adding an entry here and a handler where it is consumed.
 * Each returns the sanitised message, or null when it is malformed.
 * @type {Readonly<Record<string, (data: any, senderPeerId: string) => object|null>>}
 */
const PARSERS = Object.freeze({
  [MSG.PRESENCE]: (data) => ({
    t: MSG.PRESENCE,
    name: typeof data.name === 'string' ? data.name : '',
    mic: data.mic === true, cam: data.cam === true, hand: data.hand === true,
    screen: data.screen === true, editor: data.editor === true,
  }),
  [MSG.ACTIVITY]: (data, senderPeerId) => {
    const event = parseRelayedEvent(data.event, senderPeerId);
    return event ? { t: MSG.ACTIVITY, event } : null;
  },
  [MSG.EDITOR]: (data) => {
    if (!['start', 'stop', 'snapshot'].includes(data.op)) return null;
    const snapshot = data.snapshot === undefined ? null : parseWireSnapshot(data.snapshot);
    if (data.op === 'snapshot' && !snapshot) return null;
    return { t: MSG.EDITOR, op: data.op, snapshot };
  },
  [MSG.EDITOR_REQUEST]: signal,
  [MSG.FORCE_LEAVE]: signal,
  [MSG.ENDED]: signal,
});

/**
 * Parse any incoming data message; null when malformed or unknown.
 * @param {*} data
 * @param {string} senderPeerId
 */
export function parseMessage(data, senderPeerId) {
  if (!data || typeof data !== 'object' || typeof data.t !== 'string') return null;
  const parse = Object.hasOwn(PARSERS, data.t) ? PARSERS[data.t] : null;
  return parse ? parse(data, senderPeerId) : null;
}
