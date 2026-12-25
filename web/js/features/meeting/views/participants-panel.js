/**
 * Participants panel: invite link, search, and one row per person with mic,
 * camera and hand state, a private-chat button, a pin button and — for the
 * host — a remove button.
 */
import { html, on, raw } from '../../../core/dom.js';
import { initials } from '../model/format.js';
import { canRemove, roleLabel } from '../model/host-rules.js';
import { filterByName, orderedPeers } from '../model/participants.js';
import { inviteUrl } from '../model/room-id.js';
import { ICONS, mediaIcon } from './icons.js';

const KEYS = ['participants', 'search', 'mic', 'cam', 'hand', 'isHost', 'isCreator', 'name', 'roomId'];

function row(person, { self, removable }) {
  return html`<li class="meeting-person" data-peer="${person.peerId}">
    <span class="meeting-person-avatar" aria-hidden="true">${initials(person.name)}</span>
    <span class="meeting-person-info">
      <span class="meeting-person-name">${person.name}${self ? ' (You)' : ''}</span>
      <span class="meeting-person-role">${roleLabel(person)}${!self && !person.connected ? ' · connecting' : ''}</span>
    </span>
    <span class="meeting-person-status">
      ${person.hand ? html`<span class="meeting-person-hand" title="Hand raised">✋</span>` : ''}
      <span class="meeting-person-media ${person.mic ? 'is-on' : 'is-off'}" title="${person.mic ? 'Microphone on' : 'Microphone off'}">${raw(mediaIcon('mic', person.mic))}</span>
      <span class="meeting-person-media ${person.cam ? 'is-on' : 'is-off'}" title="${person.cam ? 'Camera on' : 'Camera off'}">${raw(mediaIcon('cam', person.cam))}</span>
      ${self ? '' : html`<button type="button" class="meeting-icon-btn" data-action="chat-with" data-peer="${person.peerId}" title="Chat privately with ${person.name}">${raw(ICONS.chatSmall)}</button>`}
      ${self ? '' : html`<button type="button" class="meeting-icon-btn" data-action="pin" data-tile-id="${person.peerId}" title="Pin ${person.name}">${raw(ICONS.pin)}</button>`}
      ${removable ? html`<button type="button" class="meeting-icon-btn is-danger" data-action="remove" data-peer="${person.peerId}" title="Remove ${person.name} from the meeting">${raw(ICONS.close)}</button>` : ''}
    </span>
  </li>`;
}

export class ParticipantsPanel {
  #root;
  #call;
  #offs = [];

  /**
   * @param {HTMLElement} host the side panel
   * @param {ReturnType<typeof import('../controller/call-read-model.js').createCallReadModel>} call  the call's read model
   * @param {object} actions
   */
  constructor(host, call, actions) {
    this.#call = call;
    this.#root = document.createElement('section');
    this.#root.className = 'meeting-people';
    this.#root.setAttribute('aria-label', 'Participants');
    this.#root.innerHTML = html`
      <header class="meeting-panel-head">
        <span class="meeting-panel-title">Participants</span>
        <button type="button" class="meeting-icon-btn" data-action="close-panel" title="Close participants">${raw(ICONS.close)}</button>
      </header>
      <div class="meeting-people-invite">
        <input class="input meeting-people-link" readonly aria-label="Invite link"/>
        <button type="button" class="meeting-icon-btn" data-action="copy-link" title="Copy invite link">${raw(ICONS.link)}</button>
      </div>
      <input class="input meeting-people-search" type="search" placeholder="Search participants" autocomplete="off" aria-label="Search participants"/>
      <div class="meeting-people-count"></div>
      <ul class="meeting-people-list"></ul>`;
    host.appendChild(this.#root);
    const search = this.#root.querySelector('.meeting-people-search');
    search.value = call.store.get('search');
    const onSearch = () => actions.setSearch(search.value);
    search.addEventListener('input', onSearch);
    this.#offs.push(
      () => search.removeEventListener('input', onSearch),
      on(this.#root, 'click', '[data-action="close-panel"]', () => actions.togglePanel('participants')),
      on(this.#root, 'click', '[data-action="copy-link"]', () => actions.copyLink()),
      on(this.#root, 'click', '[data-action="chat-with"]', (event, button) => actions.chatWith(button.dataset.peer)),
      on(this.#root, 'click', '[data-action="pin"]', (event, button) => actions.togglePin(button.dataset.tileId)),
      on(this.#root, 'click', '[data-action="remove"]', (event, button) => actions.removeParticipant(button.dataset.peer)),
      call.store.watch(KEYS, () => this.#render()),
    );
    this.#render();
  }

  destroy() {
    this.#offs.forEach((off) => off());
    this.#root.remove();
  }

  #render() {
    const s = this.#call.store.state;
    this.#root.querySelector('.meeting-people-link').value = inviteUrl(s.roomId);
    const me = { peerId: s.peerId, name: s.name, isHost: s.isHost, isCreator: s.isCreator, mic: s.mic, cam: s.cam, hand: s.hand, connected: true };
    const everyone = [me, ...orderedPeers(s.participants)];
    const shown = filterByName(everyone, s.search);
    this.#root.querySelector('.meeting-people-count').textContent = `In this meeting (${everyone.length})`;
    const markup = shown.map((person) => row(person, { self: person === me, removable: canRemove(s, person.peerId) })).join('');
    const list = this.#root.querySelector('.meeting-people-list');
    list.innerHTML = markup || html`<li class="meeting-people-empty">No one matches “${s.search}”.</li>`;
  }
}
