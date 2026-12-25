/**
 * The home page at "/": brand hero, destination buttons and cards (only for
 * enabled features), live visitor counters and the footer.
 */
import { $, html, raw, render } from '../../../core/dom.js';
import { FOOTER_LINKS, availableDestinations, homeCounters } from '../model/home-content.js';
import { APP_EVENTS } from '../../../contracts/events.js';

const REFRESH_MS = 30_000;
const DEFAULT_TITLE = 'CodeLeaf | Online Coding IDE, SQL & MongoDB Playground';

const ICONS = {
  primary: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>',
  meet: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="15" height="14" rx="2"/><path d="m17 10 5-3v10l-5-3z"/></svg>',
  exam: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 13.18v4L12 21l7-3.82v-4L12 17l-7-3.82zM12 3L1 9l11 6 9-4.91V17h2V9L12 3z"/></svg>',
};

/** The hero, one action and one card per enabled destination, and the footer. */
const homeMarkup = (destinations) => html`
    <div class="shell-home">
      <div class="shell-home-backdrop" aria-hidden="true"></div>
      <section class="shell-home-hero">
        <div class="shell-home-lockup">
          <img class="shell-home-emblem" src="/assets/branding/codeleaf-emblem.png" alt="CodeLeaf leaf circuit emblem" width="104" height="104"/>
          <img class="shell-home-wordmark" src="/assets/branding/codeleaf-wordmark.png" alt="CodeLeaf" width="270" height="72"/>
        </div>
        <h1 class="shell-home-tagline">Code. Assess. Collaborate.</h1>
        ${destinations.length ? raw(html`
          <div class="shell-home-actions">
            ${raw(destinations.map((d) => html`
              <a class="shell-home-action shell-home-action-${d.tone}" href="${d.href}">${raw(ICONS[d.tone])}<span>${d.action}</span></a>`).join(''))}
          </div>`) : ''}
        <div class="shell-home-counters" aria-live="polite"></div>
      </section>
      ${destinations.length ? raw(html`
        <section class="shell-home-cards" aria-label="What you can do">
          ${raw(destinations.map((d) => html`
            <a class="shell-home-card shell-home-card-${d.tone}" href="${d.href}">
              <span class="shell-home-card-icon">${raw(ICONS[d.tone])}</span>
              <strong class="shell-home-card-title">${d.title}</strong>
              <span class="shell-home-card-text">${d.text}</span>
            </a>`).join(''))}
        </section>`) : ''}
      <footer class="shell-home-footer">
        <span class="shell-home-credit">Developed by
          <a href="https://www.linkedin.com/in/prranith-swargam-a620a6334/" target="_blank" rel="noopener noreferrer">Prranith Swargam</a></span>
        <nav class="shell-home-links" aria-label="About CodeLeaf">
          ${raw(FOOTER_LINKS.map((link) => html`<a href="${link.href}">${link.label}</a>`).join(''))}
        </nav>
      </footer>
    </div>`;

const countersMarkup = (summary) => homeCounters(summary).map((c) => html`
    <div class="shell-home-counter">
      <span class="shell-home-counter-value">${c.live ? raw('<i class="shell-home-pulse" aria-hidden="true"></i>') : ''}${c.value}</span>
      <span class="shell-home-counter-label">${c.label}</span>
    </div>`).join('');

/**
 * Mount the home page.
 * @param {HTMLElement} host
 * @param {object} deps
 * @param {(name: string) => boolean} deps.isEnabled
 * @param {import('../../../core/events.js').EventBus} deps.events
 * @param {() => object|null} deps.latestSummary the last "analytics:summary" payload
 * @returns {() => void} cleanup
 */
export function mountHome(host, { isEnabled, events, latestSummary }) {
  document.title = DEFAULT_TITLE;
  const destinations = availableDestinations(isEnabled);
  render(host, homeMarkup(destinations));

  const countersHost = $('.shell-home-counters', host);
  const paint = (summary) => render(countersHost, countersMarkup(summary));
  paint(latestSummary());

  const off = events.on(APP_EVENTS.ANALYTICS_SUMMARY, paint);
  // Counters were already published once (an earlier visit): ask for fresh ones.
  if (latestSummary()) events.emit('analytics:refresh');
  const timer = setInterval(() => {
    if (document.visibilityState === 'visible') events.emit('analytics:refresh');
  }, REFRESH_MS);

  return () => {
    off();
    clearInterval(timer);
  };
}
