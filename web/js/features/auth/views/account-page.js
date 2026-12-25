/**
 * /account: the signed-in user's profile. A hero (cover, photo, name), tabs
 * (Profile, Links, Preferences, Security, People) and a side rail (profile
 * completion, member since, sign out). Passive View of the
 * AccountPagePresenter (MVP); each tab is its own view + presenter pair.
 */
import { $, html, on, raw, render } from '../../../core/dom.js';
import { displayName, memberSince, profileCompletion } from '../model/profile.js';
import { ACCOUNT_TABS, AccountPagePresenter } from '../presenters/account-page-presenter.js';
import { ProfileImagePresenter } from '../presenters/profile-image-presenter.js';
import { mountLinksTab } from './account-links.js';
import { readAsDataUrl } from './account-media.js';
import { mountPeopleTab } from './account-people.js';
import { mountPersonalTab } from './account-personal.js';
import { mountPreferencesTab } from './account-preferences.js';
import { mountSecurityTab } from './account-security.js';
import { toastNotifier } from './notifier.js';

/** Tab id → mount(panel, deps) → cleanup. */
const TAB_VIEWS = Object.freeze({
  profile: mountPersonalTab,
  links: mountLinksTab,
  preferences: mountPreferencesTab,
  security: mountSecurityTab,
  people: mountPeopleTab,
});

const PERSON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0H5Z"/></svg>';

const PAGE = html`
  <div class="auth-account">
    <header class="auth-account-top">
      <div><span class="auth-eyebrow">Account / Profile</span><h1 class="auth-account-title">Your profile</h1></div>
    </header>
    <section class="auth-account-hero"></section>
    <div class="auth-account-body">
      <main class="auth-account-main">
        <nav class="auth-account-tabs" role="tablist" aria-label="Account sections">
          ${raw(ACCOUNT_TABS.map((t) => html`<button type="button" role="tab" class="auth-account-tab" data-tab="${t.id}"
            id="auth-tab-${t.id}" aria-controls="auth-account-panel">${t.label}</button>`).join(''))}
        </nav>
        <section class="auth-account-panel" id="auth-account-panel" role="tabpanel"></section>
      </main>
      <aside class="auth-account-rail"></aside>
    </div>
    <input type="file" accept="image/*" hidden data-file="avatar"/>
    <input type="file" accept="image/*" hidden data-file="cover"/>
  </div>`;

/** The view port for the AccountPagePresenter; `deps` are handed to the tab views. */
function accountView(host, deps) {
  const panel = $('.auth-account-panel', host);
  let tabCleanup = null;
  return {
    paintProfile(user) {
      renderHero($('.auth-account-hero', host), user);
      renderRail($('.auth-account-rail', host), user);
    },
    selectTab(id) {
      tabCleanup?.();
      for (const button of host.querySelectorAll('[data-tab]')) {
        const selected = button.dataset.tab === id;
        button.classList.toggle('is-active', selected);
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
      }
      panel.setAttribute('aria-labelledby', `auth-tab-${id}`);
      panel.replaceChildren();
      tabCleanup = TAB_VIEWS[id](panel, deps);
    },
    pickImage: (kind) => $(`[data-file="${kind}"]`, host).click(),
    dispose: () => tabCleanup?.(),
  };
}

/**
 * @param {HTMLElement} host
 * @param {object} deps
 * @param {import('../services/account-service.js').AccountService} deps.account
 * @param {import('../services/people-directory.js').PeopleDirectory} deps.people
 * @param {import('../../../core/store.js').Store} deps.store ctx.session
 * @param {() => Promise<object>} deps.loadColleges
 * @param {(path: string, options?: object) => void} deps.navigate
 * @param {string} [deps.initialTab]
 * @returns {() => void} cleanup
 */
export function mountAccountPage(host, deps) {
  render(host, PAGE);
  const { account, navigate, store, initialTab } = deps;
  const view = accountView(host, deps);
  const images = new ProfileImagePresenter({ account, readFile: readAsDataUrl, notify: toastNotifier });
  const presenter = new AccountPagePresenter({ account, images, navigate, view, initialTab });
  presenter.start();

  const offs = [
    store.watch('user', (state) => presenter.userChanged(state.user)),
    on(host, 'click', '[data-tab]', (_, button) => presenter.selectTab(button.dataset.tab)),
    on(host, 'click', '[data-media]', (_, button) => presenter.media(button.dataset.media)),
    on(host, 'change', '[data-file]', (_, input) => {
      const file = input.files?.[0];
      input.value = '';
      presenter.imageChosen(input.dataset.file, file);
    }),
    on(host, 'click', '[data-account-action="signout"]', () => presenter.signOut()),
  ];
  return () => {
    view.dispose();
    offs.forEach((off) => off());
  };
}

function renderHero(hero, user) {
  if (!user) return;
  const hasAvatar = /^data:image\//.test(user.avatar || '');
  render(hero, html`
    <div class="auth-account-cover ${user.cover ? 'has-image' : ''}" aria-hidden="true"></div>
    <div class="auth-account-avatar">
      ${raw(hasAvatar ? html`<img src="${user.avatar}" alt="Profile photo"/>` : PERSON_SVG)}
    </div>
    <div class="auth-account-identity">
      <strong class="auth-account-name">${displayName(user)}</strong>
      <span class="auth-account-email">${user.email}</span>
      <span class="auth-account-status"><i aria-hidden="true"></i> CodeLeaf member</span>
      <p class="auth-account-bio">${user.bio || 'Build your CodeLeaf identity.'}</p>
    </div>
    <div class="auth-account-media">
      <button class="btn btn-sm btn-secondary" type="button" data-media="avatar:change">Change photo</button>
      ${hasAvatar ? raw('<button class="btn btn-sm btn-ghost" type="button" data-media="avatar:remove">Remove photo</button>') : ''}
      <button class="btn btn-sm btn-secondary" type="button" data-media="cover:change">Change cover</button>
      ${user.cover ? raw('<button class="btn btn-sm btn-ghost" type="button" data-media="cover:remove">Remove cover</button>') : ''}
    </div>`);
  const cover = $('.auth-account-cover', hero);
  if (/^data:image\//.test(user.cover || '')) cover.style.backgroundImage = `url(${JSON.stringify(user.cover)})`;
}

function renderRail(rail, user) {
  if (!user) return;
  const { percent, checklist } = profileCompletion(user);
  render(rail, html`
    <section class="auth-rail-card">
      <h2 class="auth-rail-title">Profile completion</h2>
      <div class="auth-completion">
        <div class="auth-ring" style="--auth-ring: ${percent}" role="img" aria-label="${percent}% complete"><strong>${percent}%</strong></div>
        <div><strong>${percent === 100 ? 'Your profile is complete' : 'Complete your profile'}</strong>
          <p class="muted">A complete profile helps mentors and classmates recognise you.</p></div>
      </div>
      <ul class="auth-checklist">
        ${raw(checklist.map((item) => html`<li class="${item.done ? 'is-done' : ''}">${item.label}</li>`).join(''))}
      </ul>
    </section>
    <section class="auth-rail-card">
      <h2 class="auth-rail-title">Account</h2>
      <div class="auth-stat"><span>Member since</span><strong>${memberSince(user.createdAt)}</strong></div>
      <div class="auth-stat"><span>Email</span><strong>${user.emailVerified ? 'Verified' : 'Not verified'}</strong></div>
      <button class="btn btn-danger btn-block" type="button" data-account-action="signout">Sign out</button>
    </section>`);
}
