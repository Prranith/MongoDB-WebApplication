/**
 * Meeting chat as data: messages (public or private to one participant) and
 * system lines ("Ada joined"). Messages arrive twice — instantly peer-to-peer
 * and later from the server poll — so they are de-duplicated by event id.
 *
 * @typedef {object} ChatEntry
 * @property {string} id
 * @property {'message'|'system'} kind
 * @property {string} text
 * @property {string} [from]          sender name
 * @property {string} [fromPeerId]
 * @property {boolean} [mine]
 * @property {string} [targetPeerId]  set for private messages
 * @property {string} [targetName]
 * @property {string} at              ISO time
 */

export const CHAT_TEXT_MAX = 2000;
const KEEP = 500;

export class ChatLog {
  #entries = [];
  #ids = new Set();
  #systemSeq = 0;

  /** @returns {ChatEntry[]} oldest first */
  get entries() {
    return this.#entries;
  }

  /**
   * Add an entry unless one with the same id is already there.
   * @param {ChatEntry} entry
   * @returns {boolean} whether it was added
   */
  add(entry) {
    if (!entry?.id || this.#ids.has(entry.id)) return false;
    this.#ids.add(entry.id);
    this.#entries.push(entry);
    if (this.#entries.length > KEEP) this.#ids.delete(this.#entries.shift().id);
    return true;
  }

  /** Add a local system line. */
  system(text, at = new Date().toISOString()) {
    this.#systemSeq += 1;
    return this.add({ id: `sys-${this.#systemSeq}`, kind: 'system', text, at });
  }

  has(id) {
    return this.#ids.has(id);
  }

  clear() {
    this.#entries = [];
    this.#ids.clear();
  }
}

/**
 * Turn a server chat event into an entry.
 * @param {{id: string, peerId: string, senderName: string, createdAt: string, payload: {text: string, targetPeerId?: string}}} event
 * @param {string} myPeerId
 * @param {(peerId: string) => string} nameOf  name lookup for the private target
 * @returns {ChatEntry|null}
 */
export function entryFromEvent(event, myPeerId, nameOf) {
  const text = event?.payload?.text;
  if (!event?.id || typeof text !== 'string' || !text.trim()) return null;
  const target = event.payload.targetPeerId || '';
  return {
    id: event.id,
    kind: 'message',
    text: text.slice(0, CHAT_TEXT_MAX),
    from: event.senderName || 'Participant',
    fromPeerId: event.peerId,
    mine: event.peerId === myPeerId,
    targetPeerId: target,
    targetName: target ? (target === myPeerId ? 'you' : nameOf(target)) : '',
    at: event.createdAt || new Date().toISOString(),
  };
}

/**
 * The small "Everyone" / "Private · Ada" line above a message.
 * @param {ChatEntry} entry
 */
export function audienceLabel(entry) {
  if (!entry.targetPeerId) return 'Everyone';
  return entry.mine ? `Private · to ${entry.targetName || 'participant'}` : 'Private · to you';
}

/**
 * Recipient choices: Everyone, then participants by name.
 * @param {Array<{peerId: string, name: string}>} participants
 * @returns {Array<{value: string, label: string}>}
 */
export function recipientOptions(participants) {
  return [{ value: '', label: 'Everyone' },
    ...[...participants].sort((a, b) => a.name.localeCompare(b.name)).map((p) => ({ value: p.peerId, label: p.name }))];
}

/**
 * Validate a draft before sending.
 * @param {string} raw
 * @returns {{ok: true, text: string}|{ok: false, reason: string}}
 */
export function validateDraft(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, reason: 'empty' };
  if (text.length > CHAT_TEXT_MAX) return { ok: false, reason: `Messages can be at most ${CHAT_TEXT_MAX} characters.` };
  return { ok: true, text };
}
