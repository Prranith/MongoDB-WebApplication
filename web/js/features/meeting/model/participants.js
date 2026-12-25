/**
 * The remote roster as immutable data: { [peerId]: Participant }.
 *
 * Two sources feed it: the server roster (who is in the room, names, host)
 * from the status poll, and peer-to-peer presence (mic, camera, hand, sharing).
 * The server roster is the source of truth for membership, so a peer that
 * vanished without closing its connection still disappears.
 *
 * @typedef {object} Participant
 * @property {string}  peerId
 * @property {string}  name
 * @property {number}  order      join order from the server (lower first)
 * @property {boolean} isHost
 * @property {boolean} isCreator
 * @property {boolean} mic
 * @property {boolean} cam
 * @property {boolean} hand
 * @property {boolean} screen     presenting their screen
 * @property {boolean} editor     sharing their editor
 * @property {boolean} connected  a peer-to-peer link is open
 * @property {number}  missing    consecutive status polls without this peer
 */

/** Polls a peer may be absent from the server roster before it is dropped. */
export const MISSING_POLLS_TO_DROP = 2;

const NAME_MAX = 60;

/** @returns {Participant} */
export function newParticipant(peerId, fields = {}) {
  return {
    peerId,
    name: 'Participant',
    order: Number.MAX_SAFE_INTEGER,
    isHost: false,
    isCreator: false,
    mic: true,
    cam: false,
    hand: false,
    screen: false,
    editor: false,
    connected: false,
    missing: 0,
    ...fields,
  };
}

/**
 * Merge the server roster (status.participants) into the current map.
 *
 * @param {Record<string, Participant>} current
 * @param {Array<{peerId: string, name: string, isHost: boolean, isCreator: boolean}>} serverList
 * @param {string} myPeerId
 * @returns {{participants: Record<string, Participant>, joined: Participant[], left: Participant[]}}
 */
export function mergeRoster(current, serverList, myPeerId) {
  const next = {};
  const joined = [];
  const left = [];
  const seen = new Set();
  (serverList ?? []).forEach((entry, index) => {
    if (!entry?.peerId || entry.peerId === myPeerId) return;
    seen.add(entry.peerId);
    const before = current[entry.peerId];
    const fields = {
      name: cleanName(entry.name) || before?.name || 'Participant',
      order: index,
      isHost: Boolean(entry.isHost),
      isCreator: Boolean(entry.isCreator),
      missing: 0,
    };
    next[entry.peerId] = before ? { ...before, ...fields } : newParticipant(entry.peerId, fields);
    if (!before) joined.push(next[entry.peerId]);
  });
  for (const [peerId, participant] of Object.entries(current)) {
    if (seen.has(peerId)) continue;
    const missing = participant.missing + 1;
    if (missing >= MISSING_POLLS_TO_DROP) left.push(participant);
    else next[peerId] = { ...participant, missing };
  }
  return { participants: next, joined, left };
}

/**
 * Apply a presence message received from that peer.
 * @param {Record<string, Participant>} current
 * @param {string} peerId
 * @param {{name?: string, mic?: boolean, cam?: boolean, hand?: boolean, screen?: boolean, editor?: boolean}} presence
 */
export function applyPresence(current, peerId, presence) {
  const before = current[peerId] ?? newParticipant(peerId);
  const patch = {};
  const name = cleanName(presence.name);
  if (name) patch.name = name;
  for (const key of ['mic', 'cam', 'hand', 'screen', 'editor']) {
    if (typeof presence[key] === 'boolean') patch[key] = presence[key];
  }
  return { ...current, [peerId]: { ...before, ...patch } };
}

/** Set fields of one participant (creating it when unknown). */
export function patchParticipant(current, peerId, patch) {
  const before = current[peerId] ?? newParticipant(peerId);
  return { ...current, [peerId]: { ...before, ...patch } };
}

/** Drop one participant. */
export function removeParticipant(current, peerId) {
  if (!(peerId in current)) return current;
  const next = { ...current };
  delete next[peerId];
  return next;
}

/** Remote participants in join order (ties by name). */
export function orderedPeers(current) {
  return Object.values(current).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

/**
 * Case-insensitive name search.
 * @param {Participant[]} list
 * @param {string} query
 */
export function filterByName(list, query) {
  const q = String(query ?? '').trim().toLowerCase();
  return q ? list.filter((p) => p.name.toLowerCase().includes(q)) : list;
}

/** The peer currently presenting a screen, or sharing an editor. */
export function findPresenter(current, kind) {
  return orderedPeers(current).find((p) => (kind === 'screen' ? p.screen : p.editor)) ?? null;
}

function cleanName(raw) {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '';
}
