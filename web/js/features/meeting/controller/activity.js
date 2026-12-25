/**
 * Chat, reactions and hand raising. Each action is stored on the server
 * (which assigns the id and enforces private-message visibility), then relayed
 * peer-to-peer for speed; the activity poll is the fallback. Everything is
 * de-duplicated by event id, so each message, burst and notice shows once.
 *
 * A MeetingCall colleague (Mediator) that receives only the ports it uses.
 * Incoming events are dispatched through two Strategy registries: one per
 * event type and one per participant action, so a new type or action is a new
 * table entry rather than another branch.
 */
import { entryFromEvent, validateDraft } from '../model/chat.js';
import { activityMessage } from '../model/protocol.js';
import { patchParticipant } from '../model/participants.js';

const SEEN_MAX = 1000;

/**
 * What each participant action does when it arrives from someone else:
 * `hand` patches their roster entry, `toast` notifies, and `line` (full event)
 * or `describe` (sender name) writes the chat notice.
 */
export const PARTICIPANT_ACTIONS = Object.freeze({
  'hand-raised': { hand: true, toast: (name) => `${name} raised a hand ✋`, describe: (name) => `${name} raised a hand` },
  'hand-lowered': { hand: false, describe: (name) => `${name} lowered their hand` },
  'screen-started': { describe: (name) => `${name} started presenting` },
  'screen-stopped': { describe: (name) => `${name} stopped presenting` },
  removed: {
    line: (event, { selfId, nameOf }) => {
      const target = event.payload?.detail === selfId ? 'You' : nameOf(event.payload?.detail);
      return `${target} ${target === 'You' ? 'were' : 'was'} removed by the host`;
    },
  },
});

const lookup = (table, key) => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : null);

export class Activity {
  #store;
  #chatLog;
  #events;
  #nameOf;
  #room;
  #transport;
  #presence;
  #notify;
  #seen = new Set();

  /**
   * Event-type handlers. `dedupe: false` handlers see every event (ChatLog
   * de-duplicates chat itself); the others run once per id and never for history.
   */
  static #EVENT_HANDLERS = Object.freeze({
    chat: { dedupe: false, handle: (self, event, history) => self.#chat(event, history) },
    reaction: { dedupe: true, handle: (self, event) => self.#reaction(event) },
    participant: { dedupe: true, handle: (self, event) => self.#participant(event) },
  });

  /**
   * @param {object} deps
   * @param {import('../../../core/store.js').Store} deps.store  the call state
   * @param {import('../model/chat.js').ChatLog} deps.chat
   * @param {import('../../../core/events.js').EventBus} deps.events  reaction bursts
   * @param {(peerId: string) => string} deps.nameOf
   * @param {{post: (type: string, payload: object) => Promise<object>}} deps.room
   * @param {{send: Function, broadcast: Function}} deps.transport
   * @param {() => void} deps.presence  broadcast our presence
   * @param {{message: Function, failure: Function}} deps.notify
   */
  constructor({ store, chat, events, nameOf, room, transport, presence, notify }) {
    this.#store = store;
    this.#chatLog = chat;
    this.#events = events;
    this.#nameOf = nameOf;
    this.#room = room;
    this.#transport = transport;
    this.#presence = presence;
    this.#notify = notify;
  }

  /** Add a local system line to the chat. */
  system(text) {
    if (this.#chatLog.system(text)) this.#store.set((state) => ({ chatVersion: state.chatVersion + 1 }));
  }

  /**
   * Take server events (from the poll, a peer relay, or our own post).
   * @param {object[]} events
   * @param {{history?: boolean}} [options] history: earlier activity loaded on join (no toasts/bursts)
   */
  ingest(events, { history = false } = {}) {
    for (const event of events) {
      const handler = lookup(Activity.#EVENT_HANDLERS, event.type);
      if (handler && !handler.dedupe) { handler.handle(this, event, history); continue; }
      if (!this.#markSeen(event.id) || history) continue;
      handler?.handle(this, event, history);
    }
  }

  /**
   * Send a chat message to everyone, or privately to one participant.
   * @returns {Promise<boolean>} whether it was sent
   */
  async sendChat(raw, targetPeerId = '') {
    const draft = validateDraft(raw);
    if (!draft.ok) {
      if (draft.reason !== 'empty') this.#notify.message(draft.reason, { kind: 'warning' });
      return false;
    }
    try {
      const payload = targetPeerId ? { text: draft.text, targetPeerId } : { text: draft.text };
      const event = await this.#room.post('chat', payload);
      this.ingest([event]);
      this.#relay(event, targetPeerId);
      return true;
    } catch (error) {
      this.#notify.failure(error, 'Message not sent');
      return false;
    }
  }

  /** Emoji reaction: shown at once locally, then stored and relayed. */
  async sendReaction(emoji) {
    this.#events.emit('reaction', { emoji, name: 'You', mine: true });
    try {
      const event = await this.#room.post('reaction', { emoji });
      this.#markSeen(event.id);
      this.#relay(event);
    } catch { /* a lost reaction is not worth an error */ }
  }

  /** Raise or lower your hand. */
  async setHand(up) {
    this.#store.set({ hand: up });
    this.#presence();
    this.system(up ? 'You raised your hand' : 'You lowered your hand');
    if (up) this.#notify.message('You raised your hand ✋', { kind: 'success', timeout: 2500 });
    await this.announce(up ? 'hand-raised' : 'hand-lowered');
  }

  /** Record a participant action ("screen-started", "removed"...) and relay it. */
  async announce(action, detail) {
    try {
      const event = await this.#room.post('participant', detail ? { action, detail } : { action });
      this.#markSeen(event.id);
      this.#relay(event);
    } catch { /* presence still reaches connected peers */ }
  }

  #chat(event, history) {
    const store = this.#store;
    const entry = entryFromEvent(event, store.get('peerId'), (peerId) => this.#nameOf(peerId));
    if (!entry || !this.#chatLog.add(entry)) return;
    const unseen = !history && !entry.mine && store.get('panel') !== 'chat';
    store.set((state) => ({ chatVersion: state.chatVersion + 1, unread: state.unread + (unseen ? 1 : 0) }));
    if (unseen && store.get('mini')) this.#notify.message(`${entry.from}: ${entry.text.slice(0, 80)}`, { timeout: 3000 });
  }

  #reaction(event) {
    if (event.peerId === this.#store.get('peerId')) return;
    const emoji = String(event.payload?.emoji ?? '').slice(0, 16);
    if (emoji) this.#events.emit('reaction', { emoji, name: event.senderName || 'Someone', mine: false });
  }

  #participant(event) {
    const store = this.#store;
    const selfId = store.get('peerId');
    if (event.peerId === selfId) return;
    const action = lookup(PARTICIPANT_ACTIONS, event.payload?.action);
    if (!action) return;
    const name = event.senderName || 'Someone';
    if (action.hand !== undefined) {
      store.set({ participants: patchParticipant(store.get('participants'), event.peerId, { hand: action.hand }) });
    }
    if (action.toast) this.#notify.message(action.toast(name), { timeout: 3000 });
    const line = action.line ? action.line(event, { selfId, nameOf: this.#nameOf }) : action.describe?.(name);
    if (line) this.system(line);
  }

  #relay(event, targetPeerId = '') {
    const message = activityMessage(event);
    if (targetPeerId) this.#transport.send(targetPeerId, message);
    else this.#transport.broadcast(message);
  }

  #markSeen(id) {
    if (!id || this.#seen.has(id)) return false;
    this.#seen.add(id);
    if (this.#seen.size > SEEN_MAX) this.#seen.delete(this.#seen.values().next().value);
    return true;
  }
}
