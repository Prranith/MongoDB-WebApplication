/**
 * Cookie notice, shown once per browser in the persistent dock until the
 * visitor accepts or declines (the choice is remembered).
 */
import { html, on, render } from '../../../core/dom.js';
import { legacyStorage, LocalStore } from '../../../core/storage.js';

const LEGACY_KEY = 'codeleaf-cookie-consent'; // written by the old app

/** The stored choice ('accepted' | 'declined') or null. */
function storedChoice(store) {
  const choice = store.get('cookieConsent');
  if (choice) return choice;
  return legacyStorage.text(LEGACY_KEY);
}

/**
 * Show the banner in `dock` unless the visitor already chose.
 * @param {HTMLElement} dock
 * @param {LocalStore} [store]
 */
export function showCookieConsent(dock, store = new LocalStore('shell')) {
  if (storedChoice(store)) return;
  const banner = document.createElement('section');
  banner.className = 'shell-cookie';
  banner.setAttribute('aria-label', 'Cookie notice');
  render(banner, html`
    <p class="shell-cookie-copy">We use essential cookies to keep your CodeLeaf session secure and keep you signed in across visits.
      <a href="/privacy">Privacy policy</a></p>
    <div class="shell-cookie-actions">
      <button type="button" class="btn btn-sm btn-danger" data-consent="declined">Decline</button>
      <button type="button" class="btn btn-sm btn-primary" data-consent="accepted">Accept</button>
    </div>`);
  const off = on(banner, 'click', '[data-consent]', (_, button) => {
    store.set('cookieConsent', button.dataset.consent);
    off();
    banner.remove();
  });
  dock.appendChild(banner);
}
