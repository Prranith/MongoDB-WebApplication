/**
 * Account tab: developer profile links (LinkedIn, GitHub, LeetCode…).
 * Passive View of the LinksPresenter (MVP): it renders rows and reports edits.
 */
import { $, $$, html, on, render } from '../../../core/dom.js';
import { LinksPresenter } from '../presenters/links-presenter.js';
import { formPort } from './form-feedback.js';
import { toastNotifier } from './notifier.js';

const rowMarkup = (link, index) => html`
  <div class="auth-link-row">
    <input class="input" name="links.${index}.label" placeholder="LinkedIn / GitHub / LeetCode" maxlength="40"
           value="${link.label}" aria-label="Link label"/>
    <input class="input" name="links.${index}.url" type="url" placeholder="https://..." maxlength="300"
           value="${link.url}" aria-label="Link URL"/>
    <button class="btn btn-icon btn-ghost" type="button" data-links-action="remove" aria-label="Remove link">×</button>
  </div>`;

const EMPTY = html`<p class="muted auth-links-empty">No links yet. Add your developer profiles so others can connect with you.</p>`;

const TAB = html`
  <div class="auth-section-heading">
    <span class="auth-eyebrow">Connected accounts</span>
    <h2>Social links</h2>
    <p class="muted">Add your developer profiles so others can connect with you.</p>
  </div>
  <form class="auth-form" novalidate>
    <div class="auth-links"></div>
    <span class="auth-field-error" data-error-for="links"></span>
    <div class="auth-form-actions">
      <p class="auth-message" role="status" aria-live="polite"></p>
      <button class="btn btn-secondary" type="button" data-links-action="add">+ Add link</button>
      <button class="btn btn-primary" type="submit">Save links</button>
    </div>
  </form>`;

/**
 * @param {HTMLElement} panel
 * @param {{account: import('../services/account-service.js').AccountService}} deps
 * @returns {() => void} cleanup
 */
export function mountLinksTab(panel, { account }) {
  const rows = () => $$('.auth-link-row', panel);
  const readRows = () => rows().map((row) => {
    const [label, url] = row.querySelectorAll('input');
    return { label: label.value, url: url.value };
  });

  let presenter = null;
  const view = {
    ...formPort(() => $('form', panel), () => $('.auth-message', panel)),
    showRows(links) {
      render($('.auth-links', panel), links.length ? links.map(rowMarkup).join('') : EMPTY);
      $('[data-links-action="add"]', panel).disabled = !presenter.canAdd(links.length);
    },
    focusLastRow: () => rows().at(-1)?.querySelector('input')?.focus(),
  };
  presenter = new LinksPresenter({ account, view, notify: toastNotifier });

  render(panel, TAB);
  presenter.start();

  const offs = [
    on(panel, 'submit', 'form', (event) => { event.preventDefault(); presenter.save(readRows()); }),
    on(panel, 'click', '[data-links-action="add"]', () => presenter.add(readRows())),
    on(panel, 'click', '[data-links-action="remove"]', (_, button) => {
      presenter.remove(readRows(), rows().indexOf(button.closest('.auth-link-row')));
    }),
  ];
  return () => offs.forEach((off) => off());
}
