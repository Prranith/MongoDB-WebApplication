/**
 * Account tab: find members by name, college or bio, and preview a profile.
 * Passive View of the PeoplePresenter (MVP).
 */
import { $, debounce, html, on, raw, render } from '../../../core/dom.js';
import { displayName, memberSince, safeLinkUrl } from '../model/profile.js';
import { PeoplePresenter } from '../presenters/people-presenter.js';

const EMPTY = html`<p class="muted auth-people-empty">Start typing to discover CodeLeaf members.</p>`;

const avatar = (person) => raw(/^data:image\//.test(person.avatar || '')
  ? html`<img src="${person.avatar}" alt=""/>`
  : html`<span aria-hidden="true">${displayName(person).slice(0, 1).toUpperCase()}</span>`);

const resultMarkup = (person) => html`
  <li><button class="auth-person" type="button" data-person-id="${person.id}">
    <span class="auth-person-avatar">${avatar(person)}</span>
    <span class="auth-person-text"><strong>${displayName(person)}</strong>
      <small class="muted">${person.college || person.bio || 'CodeLeaf member'}</small></span>
  </button></li>`;

function previewMarkup(profile) {
  const links = (profile.links ?? []).map((link) => ({ ...link, url: safeLinkUrl(link.url) })).filter((link) => link.url);
  return html`
    <div class="auth-preview-head">
      <span class="auth-person-avatar auth-preview-avatar">${avatar(profile)}</span>
      <div><h3>${displayName(profile)}</h3>${profile.email ? raw(html`<p class="muted">${profile.email}</p>`) : ''}</div>
      <button class="btn btn-icon btn-ghost" type="button" data-people-action="close" aria-label="Close profile preview">×</button>
    </div>
    <dl class="auth-preview-grid">
      <div><dt>College / University</dt><dd>${profile.college || 'Not provided'}</dd></div>
      <div><dt>Member since</dt><dd>${memberSince(profile.createdAt)}</dd></div>
    </dl>
    <p class="auth-preview-bio">${profile.bio || 'No introduction added yet.'}</p>
    ${links.length ? raw(html`<div class="auth-preview-links">
      ${raw(links.map((link) => html`<a href="${link.url}" target="_blank" rel="noopener noreferrer" data-external>${link.label || 'Website'}</a>`).join(''))}
    </div>`) : ''}`;
}

const TAB = html`
  <div class="auth-section-heading">
    <span class="auth-eyebrow">CodeLeaf community</span>
    <h2>Find people</h2>
    <p class="muted">Search members by name, college, or bio.</p>
  </div>
  <div class="auth-people-search">
    <input class="input" type="search" placeholder="Search profiles" autocomplete="off" maxlength="200" aria-label="Search profiles"/>
    <button class="btn btn-secondary" type="button" data-people-action="clear">Clear</button>
  </div>
  <ul class="auth-people-results" aria-live="polite">${raw(EMPTY)}</ul>
  <button class="btn btn-secondary btn-sm auth-people-more" type="button" data-people-action="more" hidden>Load more</button>
  <section class="auth-preview" hidden></section>`;

/** The view port for the PeoplePresenter. */
function peopleView(panel) {
  const results = $('.auth-people-results', panel);
  const more = $('[data-people-action="more"]', panel);
  const preview = $('.auth-preview', panel);
  return {
    get isConnected() { return panel.isConnected; },
    showEmpty: () => render(results, EMPTY),
    showSearching: () => render(results, html`<li class="muted auth-people-empty">Searching…</li>`),
    showResults(people, { append }) {
      const items = people.map(resultMarkup).join('');
      if (append) results.insertAdjacentHTML('beforeend', items);
      else render(results, items || html`<li class="muted auth-people-empty">No matching profiles found.</li>`);
    },
    showSearchError: (message) => render(results, html`<li class="auth-people-empty auth-people-error">${message}</li>`),
    setMore: (visible) => { more.hidden = !visible; },
    clearQuery: () => { $('input[type="search"]', panel).value = ''; },
    showPreviewLoading() {
      preview.hidden = false;
      render(preview, html`<p class="muted">Loading profile…</p>`);
    },
    showPreview: (profile) => render(preview, previewMarkup(profile)),
    showPreviewFailed: () => render(preview, html`<p class="muted">Unable to load this profile.</p>`),
    hidePreview: () => { preview.hidden = true; },
  };
}

/**
 * @param {HTMLElement} panel
 * @param {{people: import('../services/people-directory.js').PeopleDirectory}} deps
 * @returns {() => void} cleanup
 */
export function mountPeopleTab(panel, { people }) {
  render(panel, TAB);
  const presenter = new PeoplePresenter({ people, view: peopleView(panel) });
  const ACTIONS = { more: () => presenter.more(), close: () => presenter.closePreview(), clear: () => presenter.clear() };

  const onInput = debounce((value) => presenter.setQuery(value), 200);
  const offs = [
    on(panel, 'input', 'input[type="search"]', (_, input) => onInput(input.value)),
    on(panel, 'click', '[data-person-id]', (_, button) => presenter.show(button.dataset.personId)),
    on(panel, 'click', '[data-people-action]', (_, button) => ACTIONS[button.dataset.peopleAction]?.()),
  ];
  return () => {
    presenter.dispose();
    offs.forEach((off) => off());
  };
}
