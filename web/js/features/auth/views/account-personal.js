/**
 * Account tab: name, phone, college and bio (email is shown read-only).
 * Passive View of the PersonalPresenter (MVP).
 */
import { $, html, on, render } from '../../../core/dom.js';
import { BIO_MAX } from '../model/validation.js';
import { PersonalPresenter } from '../presenters/personal-presenter.js';
import { CollegeField } from './college-field.js';
import { formPort } from './form-feedback.js';
import { toastNotifier } from './notifier.js';

const formMarkup = (user) => html`
  <div class="auth-section-heading">
    <span class="auth-eyebrow">Personal information</span>
    <h2>Personal information</h2>
    <p class="muted">Update your personal details and how others see you on CodeLeaf.</p>
  </div>
  <form class="auth-form auth-account-form" novalidate>
    <div class="auth-grid">
      <label class="auth-field"><span class="auth-field-label">Full name <em>*</em></span>
        <input class="input" name="name" autocomplete="name" maxlength="100" value="${user.name}" required/>
        <span class="auth-field-error" data-error-for="name"></span></label>
      <label class="auth-field"><span class="auth-field-label">Email address</span>
        <input class="input" value="${user.email}" disabled/>
        <span class="field-hint">Your sign-in email cannot be changed.</span></label>
      <label class="auth-field"><span class="auth-field-label">Phone number</span>
        <input class="input" name="phone" type="tel" autocomplete="tel" maxlength="30" placeholder="Your phone number" value="${user.phone}"/>
        <span class="field-hint">This is private to you.</span>
        <span class="auth-field-error" data-error-for="phone"></span></label>
      <div class="auth-field"><label class="auth-field-label" for="profile-college">College / University <em>*</em></label>
        <div class="auth-college" data-college-slot></div>
        <span class="auth-field-error" data-error-for="college"></span></div>
    </div>
    <label class="auth-field"><span class="auth-field-label">Bio</span>
      <textarea class="textarea auth-bio" name="bio" rows="4" maxlength="${BIO_MAX}"
                placeholder="Tell the CodeLeaf community about yourself">${user.bio}</textarea>
      <span class="field-hint">Shown on your public profile · <span data-bio-count>${user.bio.length}</span>/${BIO_MAX}</span>
      <span class="auth-field-error" data-error-for="bio"></span></label>
    <div class="auth-form-actions">
      <p class="auth-message" role="status" aria-live="polite"></p>
      <button class="btn btn-secondary" type="button" data-personal-action="discard">Discard changes</button>
      <button class="btn btn-primary" type="submit">Save changes</button>
    </div>
  </form>`;

/**
 * @param {HTMLElement} panel
 * @param {{account: import('../services/account-service.js').AccountService, loadColleges: Function}} deps
 * @returns {() => void} cleanup
 */
export function mountPersonalTab(panel, { account, loadColleges }) {
  let college = null;
  const view = formPort(() => $('form', panel), () => $('.auth-message', panel));
  const presenter = new PersonalPresenter({ account, view, notify: toastNotifier });

  const paint = () => {
    const user = account.user;
    render(panel, formMarkup(user));
    college = new CollegeField($('[data-college-slot]', panel), { load: loadColleges, value: user.college, id: 'profile-college' });
  };

  const save = (event) => {
    event.preventDefault();
    const { elements } = $('form', panel);
    presenter.save({ name: elements.name.value, phone: elements.phone.value, college: college.value, bio: elements.bio.value });
  };

  paint();
  const offs = [
    on(panel, 'submit', 'form', save),
    on(panel, 'click', '[data-personal-action="discard"]', paint),
    on(panel, 'input', '[name="bio"]', (_, input) => { $('[data-bio-count]', panel).textContent = String(input.value.length); }),
  ];
  return () => offs.forEach((off) => off());
}
