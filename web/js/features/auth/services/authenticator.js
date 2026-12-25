/**
 * Authenticator (Facade): the sign-in, sign-up, verification and password
 * reset flows over the identity API, recording the outcome in the session.
 * The dialog and the reset page depend on this, never on the HTTP client.
 */
export class Authenticator {
  #auth;
  #session;

  /**
   * @param {object} deps
   * @param {import('../../../api/auth.js').AuthApi} deps.auth  ctx.api.auth
   * @param {Pick<import('../session.js').SessionController, 'signedIn'|'cleared'>} deps.session
   */
  constructor({ auth, session }) {
    this.#auth = auth;
    this.#session = session;
  }

  /** Sign in and record the user. @returns {Promise<object>} UserOut */
  async signIn({ email, password }) {
    const { user } = await this.#auth.signIn({ email, password });
    this.#session.signedIn(user, { created: false });
    return user;
  }

  /**
   * Start a sign-up; the server emails a code.
   * @returns {Promise<string>} the email the code was sent to
   */
  async startSignup({ name, email, password, college }) {
    const started = await this.#auth.signup({ name, email, password, college });
    return started?.email || email;
  }

  /** Confirm the emailed code; the new account is signed in. @returns {Promise<object>} UserOut */
  async verifySignup({ email, code }) {
    const { user } = await this.#auth.verifySignup({ email, code });
    this.#session.signedIn(user, { created: true });
    return user;
  }

  /** Send a new verification code. */
  resendCode(email) {
    return this.#auth.resendCode(email);
  }

  /** Email a password reset link (the server answers the same whether or not the account exists). */
  forgotPassword(email) {
    return this.#auth.forgotPassword(email);
  }

  /** Choose a new password from a reset link; the server signs every session out, so we forget ours. */
  async resetPassword({ token, newPassword }) {
    await this.#auth.resetPassword({ token, newPassword });
    this.#session.cleared();
  }
}
