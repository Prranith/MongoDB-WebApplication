/**
 * The sign-in dialog's flow as an explicit State machine. Each step (sign in,
 * create account, verify the emailed code, forgot password) is a state that
 * knows how to validate its form, what to send through the Authenticator,
 * which steps it may move to, and what happens on entry. Choosing a new
 * password from the emailed link is the /reset-password page
 * (ResetPasswordPresenter), not a dialog state.
 *
 *   signin ──▶ signup ──(code sent)──▶ verify ──(verified)──▶ signed in
 *     │  ▲        ▲                      │
 *     ▼  │        └───────(different email)┘
 *   forgot
 *
 * The presenter (MVP) is DOM-free. View port:
 *   ensureOpen(), teardown(), isOpen, render(mode),
 *   status(text, kind), showProblems(problems), clearProblems(),
 *   busy(label) → {restore(), current} (current: the form is still shown),
 *   startCooldown(), collegeValue(), codeValue().
 */
import { MODES } from '../model/auth-modes.js';
import { validateCode, validateEmailOnly, validateSignIn, validateSignUp } from '../model/validation.js';
import { problemsFrom } from './form-submission.js';

/**
 * The states. `next` lists the steps a dialog button may move to;
 * `submit(flow)` sends the form and performs the resulting transition.
 */
export const AUTH_STATES = Object.freeze({
  signin: {
    next: ['signup', 'forgot'],
    validate: (flow) => validateSignIn(flow.draft),
    async submit(flow) {
      await flow.authenticator.signIn({ email: flow.email, password: flow.draft.password });
      flow.complete();
    },
  },
  signup: {
    next: ['signin'],
    validate: (flow) => validateSignUp({ ...flow.draft, college: flow.view.collegeValue() }),
    async submit(flow) {
      const { draft } = flow;
      draft.email = await flow.authenticator.startSignup({
        name: draft.name.trim(), email: flow.email, password: draft.password, college: flow.view.collegeValue(),
      });
      flow.enter('verify');
      flow.view.status('We sent a verification code to your email.', 'success');
    },
  },
  verify: {
    next: ['signup'],
    enter: (flow) => flow.view.startCooldown(),
    validate: (flow) => validateCode(flow.view.codeValue()),
    async submit(flow) {
      const code = String(flow.view.codeValue() ?? '').trim();
      await flow.authenticator.verifySignup({ email: flow.email, code });
      flow.complete();
    },
  },
  forgot: {
    next: ['signin'],
    validate: (flow) => validateEmailOnly(flow.draft.email),
    async submit(flow) {
      await flow.authenticator.forgotPassword(flow.email);
      flow.view.status('If an account exists for that email, a reset link has been sent.', 'success');
    },
  },
});

export class AuthFlow {
  /** Values kept across steps. */
  draft = { name: '', email: '', password: '' };
  /** Why sign-in was asked for (shown above the form). */
  notice = '';
  authenticator;
  view;
  #mode = 'signin';
  #then = null;

  /**
   * @param {object} deps
   * @param {Pick<import('../services/authenticator.js').Authenticator, 'signIn'|'startSignup'|'verifySignup'|'forgotPassword'|'resendCode'>} deps.authenticator
   * @param {object} deps.view
   */
  constructor({ authenticator, view }) {
    this.authenticator = authenticator;
    this.view = view;
  }

  get mode() {
    return this.#mode;
  }

  /** The email as typed, trimmed. */
  get email() {
    return this.draft.email.trim();
  }

  /**
   * Open (or retarget) the dialog. The latest `then` wins.
   * @param {{mode?: keyof AUTH_STATES, then?: Function|null, notice?: string, message?: string}} [options]
   */
  open({ mode = 'signin', then = null, notice = '', message = '' } = {}) {
    this.#then = typeof then === 'function' ? then : null;
    this.notice = notice;
    this.view.ensureOpen();
    this.enter(mode);
    if (message) this.view.status(message, 'success');
  }

  /** Enter a state unconditionally (opening, or a transition a state performs). */
  enter(mode) {
    this.#mode = mode in AUTH_STATES ? mode : 'signin';
    this.view.render(this.#mode);
    AUTH_STATES[this.#mode].enter?.(this);
  }

  /** A dialog button asked for another step; only the current state's transitions are allowed. */
  go(mode) {
    if (AUTH_STATES[this.#mode].next.includes(mode)) this.enter(mode);
  }

  /** A form field changed. */
  input(name, value) {
    if (name in this.draft) this.draft[name] = value;
  }

  /** Submit the current state's form. */
  async submit() {
    const state = AUTH_STATES[this.#mode];
    const problems = state.validate(this);
    if (problems) {
      this.view.showProblems(problems);
      return;
    }
    this.view.clearProblems();
    const label = MODES[this.#mode].busy;
    this.view.status(label, 'info');
    const form = this.view.busy(label);
    try {
      await state.submit(this);
    } catch (error) {
      if (form.current) this.view.showProblems(problemsFrom(error));
    } finally {
      if (form.current) form.restore();
    }
  }

  /** Send a new verification code. */
  async resend() {
    try {
      this.view.status('Sending a new code…', 'info');
      await this.authenticator.resendCode(this.email);
      this.view.status('A new verification code was sent.', 'success');
      this.view.startCooldown();
    } catch (error) {
      this.view.status(problemsFrom(error).message, 'error');
    }
  }

  /** Signed in: close the dialog, then run the pending action. */
  complete() {
    const then = this.#then;
    this.#then = null;
    this.dismiss();
    if (then) {
      try { then(); } catch (error) { console.error('[auth] post sign-in action failed', error); }
    }
  }

  /** Close without signing in; the pending action is dropped. */
  dismiss() {
    if (!this.view.isOpen) return;
    this.view.teardown();
    this.#then = null;
    this.draft.password = '';
  }
}
