/**
 * The invite page: screens shown while an invite link resolves, or when it
 * leads nowhere, and `mountInvite`, which drives them from the
 * InviteResolver service.
 */
import { html, on, raw, render } from '../../../core/dom.js';
import { parseInvite } from '../model/invite.js';

const MESSAGES = {
  missing: (display) => ({
    title: 'Room not found or expired',
    text: `Room ${display} is not open. It may have ended, expired, or the number may be mistyped.`,
  }),
  invalid: (display) => ({
    title: 'This invite link is not valid',
    text: display ? `"${display}" is not a CodeLeaf room number. Room numbers have 11 digits, like 123 4567 8901.`
      : 'The link does not contain a room number.',
  }),
  offline: () => ({ title: 'You appear to be offline', text: 'We could not reach CodeLeaf to open this room. Check your connection and try again.' }),
  error: () => ({ title: 'We could not open this room', text: 'Something went wrong while looking up the room. Please try again.' }),
};

/** "Opening room…" while the lookup runs. */
export function renderResolving(host, display) {
  render(host, html`
    <section class="invites-page" role="status">
      <span class="spinner invites-spinner" aria-hidden="true"></span>
      <p class="invites-text">Opening room <strong class="invites-room">${display}</strong>…</p>
    </section>`);
}

/**
 * A friendly dead end with a way home (and Retry for transient failures).
 * @param {HTMLElement} host
 * @param {'missing'|'invalid'|'offline'|'error'} kind
 * @param {string} display formatted room number
 */
export function renderFailure(host, kind, display) {
  const { title, text } = MESSAGES[kind](display);
  const retry = kind === 'offline' || kind === 'error';
  render(host, html`
    <section class="invites-page" aria-labelledby="invites-title">
      <img class="invites-emblem" src="/assets/branding/codeleaf-emblem.png" alt="" width="56" height="56"/>
      <h1 id="invites-title" class="invites-title">${title}</h1>
      <p class="invites-text">${text}</p>
      <div class="invites-actions">
        ${retry ? raw('<button class="btn btn-secondary" type="button" data-invite-action="retry">Try again</button>') : ''}
        <a class="btn btn-primary" href="/">Go to CodeLeaf home</a>
      </div>
    </section>`);
}

/**
 * Resolve one invite inside a mounted view.
 * @param {HTMLElement} host
 * @param {string} rawId the /j/<roomId> path segment
 * @param {{resolver: import('../services/invite-resolver.js').InviteResolver, navigate: (target: string) => void}} deps
 * @returns {() => void} cleanup (aborts the lookup)
 */
export function mountInvite(host, rawId, { resolver, navigate }) {
  const invite = parseInvite(rawId);
  const controller = new AbortController();

  const resolve = async () => {
    if (invite.valid) renderResolving(host, invite.display);
    const outcome = await resolver.resolve(invite, { signal: controller.signal });
    if (!outcome) return;
    if (outcome.target) navigate(outcome.target);
    else renderFailure(host, outcome.failure, outcome.display);
  };

  const offRetry = on(host, 'click', '[data-invite-action="retry"]', () => resolve());
  resolve();
  return () => {
    controller.abort();
    offRetry();
  };
}
