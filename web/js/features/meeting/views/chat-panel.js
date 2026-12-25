/**
 * Meeting chat drawer: messages to everyone or privately to one participant.
 * Messages are plain text (escaped); the log is rendered incrementally.
 */
import { html, on, raw } from '../../../core/dom.js';
import { audienceLabel, recipientOptions } from '../model/chat.js';
import { orderedPeers } from '../model/participants.js';
import { ICONS } from './icons.js';

const timeOf = (iso) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};

function entryMarkup(entry) {
  if (entry.kind === 'system') return html`<div class="meeting-chat-msg is-system">${entry.text}</div>`;
  return html`<div class="meeting-chat-msg ${entry.mine ? 'is-mine' : 'is-other'}${entry.targetPeerId ? ' is-private' : ''}">
    <div class="meeting-chat-head"><span class="meeting-chat-sender">${entry.mine ? 'You' : entry.from}</span>
      <span class="meeting-chat-meta">${audienceLabel(entry)} · ${timeOf(entry.at)}</span></div>
    <div class="meeting-chat-text">${entry.text}</div></div>`;
}

export class ChatPanel {
  #root;
  #call;
  #actions;
  #lastId = '';
  #offs = [];

  /**
   * @param {HTMLElement} host the side panel
   * @param {ReturnType<typeof import('../controller/call-read-model.js').createCallReadModel>} call  the call's read model
   * @param {object} actions
   */
  constructor(host, call, actions) {
    this.#call = call;
    this.#actions = actions;
    this.#root = document.createElement('section');
    this.#root.className = 'meeting-chat';
    this.#root.setAttribute('aria-label', 'Meeting chat');
    this.#root.innerHTML = html`
      <header class="meeting-panel-head">
        <span class="meeting-panel-title">Meeting chat</span>
        <label class="meeting-chat-to">To
          <select class="meeting-chat-recipient select" aria-label="Message recipient"></select>
        </label>
        <button type="button" class="meeting-icon-btn" data-action="close-panel" title="Close chat">${raw(ICONS.close)}</button>
      </header>
      <div class="meeting-chat-log" role="log" aria-live="polite"></div>
      <form class="meeting-chat-form">
        <input class="meeting-chat-input input" maxlength="2000" autocomplete="off" placeholder="Type a message… (Enter to send)" aria-label="Message"/>
        <button type="submit" class="btn btn-primary btn-sm" data-rate-limited>Send</button>
      </form>`;
    host.appendChild(this.#root);
    const form = this.#root.querySelector('form');
    const select = this.#root.querySelector('select');
    const submit = async (event) => {
      event.preventDefault();
      const input = form.querySelector('input');
      if (await actions.sendChat(input.value)) input.value = '';
      input.focus();
    };
    form.addEventListener('submit', submit);
    select.addEventListener('change', () => actions.setChatTarget(select.value));
    this.#offs.push(
      () => form.removeEventListener('submit', submit),
      on(this.#root, 'click', '[data-action="close-panel"]', () => actions.togglePanel('chat')),
      call.store.watch(['chatVersion'], () => this.#renderLog()),
      call.store.watch(['participants', 'chatTarget'], () => this.#renderRecipients()),
    );
    this.#renderLog();
    this.#renderRecipients();
  }

  focus() {
    this.#root.querySelector('input').focus();
  }

  destroy() {
    this.#offs.forEach((off) => off());
    this.#root.remove();
  }

  #renderLog() {
    const log = this.#root.querySelector('.meeting-chat-log');
    const entries = this.#call.chatEntries();
    const last = this.#lastId ? entries.findIndex((entry) => entry.id === this.#lastId) : -1;
    if (last === -1) {
      log.innerHTML = entries.map(entryMarkup).join('');
    } else {
      log.insertAdjacentHTML('beforeend', entries.slice(last + 1).map(entryMarkup).join(''));
      while (log.childElementCount > entries.length) log.firstElementChild.remove(); // the log rotated
    }
    this.#lastId = entries.at(-1)?.id ?? '';
    log.scrollTop = log.scrollHeight;
  }

  #renderRecipients() {
    const s = this.#call.store.state;
    const select = this.#root.querySelector('select');
    const options = recipientOptions(orderedPeers(s.participants));
    select.innerHTML = options.map((o) => html`<option value="${o.value}">${o.label}</option>`).join('');
    select.value = options.some((o) => o.value === s.chatTarget) ? s.chatTarget : '';
    const target = options.find((o) => o.value === s.chatTarget && o.value);
    this.#root.querySelector('input').placeholder = target ? `Message ${target.label} privately…` : 'Type a message… (Enter to send)';
  }
}
