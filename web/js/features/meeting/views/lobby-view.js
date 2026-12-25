/**
 * /meetings — choose to create or join; shows a "return to your call" banner
 * while a call runs in the dock.
 */
import { html, on, raw } from '../../../core/dom.js';
import { ICONS } from './icons.js';

/**
 * @param {HTMLElement} host
 * @param {import('../controller/meeting-service.js').MeetingService} service
 * @returns {() => void} cleanup
 */
export function renderLobbyView(host, service) {
  const render = () => {
    const call = service.current;
    const s = call?.store.state;
    host.innerHTML = html`
      <div class="meeting-page">
        <header class="meeting-page-head">
          <h1 class="meeting-page-title">Meetings</h1>
          <p class="meeting-page-sub">// Create a room or join an existing video call</p>
        </header>
        ${call ? html`<div class="meeting-callout" role="status">
          <span class="meeting-callout-dot" aria-hidden="true"></span>
          <span>You're in <b>${s.title}</b> <span class="mono">${s.display}</span></span>
          <button type="button" class="btn btn-primary btn-sm" data-action="restore">Return to the call</button>
        </div>` : ''}
        <div class="meeting-choices">
          <a class="meeting-choice" href="/meetings/new">
            <span class="meeting-choice-icon">${raw(ICONS.video)}</span>
            <span class="meeting-choice-name">Create meeting</span>
            <span class="meeting-choice-desc">Start a new room, share the meeting ID and invite others to your video call, screen and editor.</span>
          </a>
          <a class="meeting-choice" href="/meetings/join">
            <span class="meeting-choice-icon">${raw(ICONS.join)}</span>
            <span class="meeting-choice-name">Join meeting</span>
            <span class="meeting-choice-desc">Enter the meeting ID shared by the host to join their live video call.</span>
          </a>
        </div>
      </div>`;
  };
  render();
  const offs = [
    on(host, 'click', '[data-action="restore"]', () => service.restore()),
    service.changes.on('changed', render),
  ];
  return () => offs.forEach((off) => off());
}
