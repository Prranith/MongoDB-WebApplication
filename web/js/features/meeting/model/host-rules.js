/**
 * Host rules as the client applies them. The server enforces the same rules
 * (only the host removes or ends; the host cannot remove themselves); these
 * only decide which controls to show and what to tell the user.
 */

/**
 * @param {{isHost: boolean, peerId: string}} me
 * @param {string} targetPeerId
 */
export function canRemove(me, targetPeerId) {
  return Boolean(me.isHost && targetPeerId && targetPeerId !== me.peerId);
}

/** @param {{isHost: boolean}} me */
export function canEndForEveryone(me) {
  return Boolean(me.isHost);
}

/**
 * The notice to show when the host role moves, or null.
 * @param {boolean} wasHost
 * @param {boolean} isHost
 */
export function hostChangeNotice(wasHost, isHost) {
  if (wasHost === isHost) return null;
  return isHost ? 'You are now the meeting host' : 'The host role moved to another participant';
}

/**
 * Role label in the participants panel.
 * @param {{isHost: boolean, isCreator: boolean}} participant
 */
export function roleLabel(participant) {
  if (participant.isHost) return participant.isCreator ? 'Organizer · Host' : 'Host';
  return participant.isCreator ? 'Organizer' : 'Participant';
}

/**
 * Whether a peer-to-peer control message ("you were removed", "meeting
 * ended") may come from this sender: only the current host may send one, and
 * the client still confirms with the server before acting on it.
 * @param {string} senderPeerId
 * @param {string} hostPeerId
 */
export function trustedHostMessage(senderPeerId, hostPeerId) {
  return Boolean(senderPeerId && hostPeerId && senderPeerId === hostPeerId);
}
