/**
 * The sign-in / sign-up dialog (passive View of the AuthFlow presenter, MVP):
 * the overlay, focus trap, step markup, college picker and the "Resend code"
 * cooldown. Which step is shown and what each step sends is decided by the
 * AuthFlow state machine; after a successful sign-in the pending `then` runs.
 */
import { $, on, render } from '../../../core/dom.js';
import { MODES } from '../model/auth-modes.js';
import { AuthFlow } from '../presenters/auth-flow.js';
import { cardMarkup } from './auth-dialog-markup.js';
import { CollegeField } from './college-field.js';
import { clearProblems, setBusy, setStatus, showProblems } from './form-feedback.js';

const RESEND_COOLDOWN_S = 30;
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]):not([hidden]), select:not([disabled]), a[href]';

export class AuthDialog {
  #flow;
  #loadColleges;
  #overlay = null;
  #college = null;
  #cooldownTimer = null;
  #returnFocus = null;
  #disposers = [];

  /**
   * @param {object} deps
   * @param {import('../services/authenticator.js').Authenticator} deps.authenticator
   * @param {() => Promise<{items: string[], otherValue: string}>} deps.loadColleges
   */
  constructor({ authenticator, loadColleges }) {
    this.#loadColleges = loadColleges;
    this.#flow = new AuthFlow({ authenticator, view: this.#port() });
  }

  get isOpen() {
    return Boolean(this.#overlay);
  }

  /**
   * Open (or retarget) the dialog. The latest `then` wins.
   * @param {{mode?: keyof MODES, then?: Function|null, notice?: string, message?: string}} [options]
   */
  open(options) {
    this.#flow.open(options);
  }

  /** Close without signing in; the pending action is dropped. */
  close() {
    this.#flow.dismiss();
  }

  /** The view port the AuthFlow presenter drives. */
  #port() {
    const form = () => $('.auth-form', this.#overlay);
    const status = () => $('.auth-message', this.#overlay);
    const dialog = this;
    return {
      get isOpen() { return dialog.isOpen; },
      ensureOpen: () => { if (!this.#overlay) this.#create(); },
      teardown: () => this.#teardown(),
      render: (mode) => this.#render(mode),
      status: (text, kind) => setStatus(status(), text, kind),
      showProblems: (problems) => showProblems(form(), problems, status()),
      clearProblems: () => clearProblems(form()),
      busy: (label) => {
        const current = form();
        const restore = setBusy(current, label);
        return { restore, get current() { return current.isConnected; } };
      },
      startCooldown: () => this.#startCooldown(),
      collegeValue: () => this.#college?.value ?? '',
      codeValue: () => $('[name="code"]', this.#overlay)?.value,
    };
  }

  #create() {
    this.#returnFocus = document.activeElement;
    this.#overlay = document.createElement('div');
    this.#overlay.className = 'auth-overlay';
    this.#overlay.innerHTML = '<section class="auth-card" role="dialog" aria-modal="true" aria-labelledby="auth-title"></section>';
    document.body.appendChild(this.#overlay);
    const keydown = (event) => this.#onKey(event);
    document.addEventListener('keydown', keydown);
    this.#disposers.push(
      () => document.removeEventListener('keydown', keydown),
      on(this.#overlay, 'click', '[data-auth-action]', (_, target) => this.#onAction(target.dataset.authAction)),
      on(this.#overlay, 'submit', '.auth-form', (event) => { event.preventDefault(); this.#flow.submit(); }),
      on(this.#overlay, 'input', 'input', (_, input) => this.#flow.input(input.name, input.value)),
    );
    this.#overlay.addEventListener('mousedown', (event) => { if (event.target === this.#overlay) this.close(); });
  }

  #teardown() {
    clearInterval(this.#cooldownTimer);
    this.#disposers.splice(0).forEach((dispose) => dispose());
    this.#overlay.remove();
    this.#overlay = null;
    this.#returnFocus?.focus?.();
  }

  #render(mode) {
    const card = $('.auth-card', this.#overlay);
    render(card, cardMarkup(mode, this.#flow.draft, this.#flow.notice));
    const slot = $('[data-college-slot]', card);
    this.#college = slot ? new CollegeField(slot, { load: this.#loadColleges, value: this.#college?.value ?? '', id: 'auth-college' }) : this.#college;
    const first = card.querySelector(mode === 'verify' ? '[name="code"]' : 'input:not([value]), input[value=""]')
      ?? card.querySelector('input');
    first?.focus();
  }

  #onAction(action) {
    if (action === 'close') return this.close();
    if (action === 'resend') return this.#flow.resend();
    if (action.startsWith('mode:')) return this.#flow.go(action.slice(5));
    return undefined;
  }

  #onKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    } else if (event.key === 'Tab') {
      const items = [...this.#overlay.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const [first, last] = [items[0], items[items.length - 1]];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  }

  /** Disable "Resend code" for a short while after a code was sent. */
  #startCooldown() {
    clearInterval(this.#cooldownTimer);
    const button = $('[data-auth-action="resend"]', this.#overlay);
    if (!button) return;
    let left = RESEND_COOLDOWN_S;
    const tick = () => {
      if (!button.isConnected || left <= 0) {
        clearInterval(this.#cooldownTimer);
        button.disabled = false;
        button.textContent = MODES.verify.secondary.label;
        return;
      }
      button.disabled = true;
      button.textContent = `Resend code (${left}s)`;
      left -= 1;
    };
    tick();
    this.#cooldownTimer = setInterval(tick, 1000);
  }
}
