/**
 * Clients for the identity service: sessions and sign-up (/api/v1/auth),
 * profiles (/api/v1/users) and the college list (/api/v1/colleges).
 * Shapes follow codeleaf/services/identity/api/{router,schemas}.py.
 *
 * user (UserOut): {id, email, name, avatar, cover, college, bio, phone,
 *   links: [{label, url}],
 *   preferences: {emailNotifications, assessmentReminders, profileVisibility: 'members'|'public'},
 *   emailVerified, createdAt}
 *
 * Validation failures are 422 VALIDATION_FAILED with details.fields: [{field, message}].
 * Every auth write is rate limited (429 RATE_LIMITED, details.retryAfter).
 */
export class AuthApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /** @returns {Promise<{authenticated: boolean, user: object|null}>} public, never 401 */
  session() {
    return this.#http.get('/api/v1/auth/session');
  }

  /**
   * Start sign-up; emails a 6-digit code. Nothing is stored until it is confirmed.
   * 201 {verificationRequired: true, email}; 409 ACCOUNT_EXISTS; 503 SERVICE_UNAVAILABLE (email not sent).
   */
  signup({ name, email, password, college }) {
    return this.#http.post('/api/v1/auth/signup', { name, email, password, college });
  }

  /**
   * Confirm the code: creates the account and signs it in (sets the session cookie).
   * 201 {authenticated, user}; 422 INVALID_CODE {details.attemptsRemaining};
   * 410 VERIFICATION_EXPIRED (expired or locked: request a new code).
   */
  verifySignup({ email, code }) {
    return this.#http.post('/api/v1/auth/signup/verify', { email, code });
  }

  /** Email a new code. 204; 404 NOT_FOUND when no sign-up is pending for the email. */
  resendCode(email) {
    return this.#http.post('/api/v1/auth/signup/resend', { email });
  }

  /**
   * Sign in (sets the session cookie). 201 {authenticated, user};
   * 401 INVALID_CREDENTIALS; 403 ACCOUNT_SUSPENDED / EMAIL_NOT_VERIFIED.
   */
  signIn({ email, password }) {
    return this.#http.post('/api/v1/auth/sessions', { email, password });
  }

  /** Sign out the current session (clears the cookie). 204. */
  signOut() {
    return this.#http.delete('/api/v1/auth/sessions/current');
  }

  /** Email a reset link to /reset-password?token=. Always 204 (never reveals whether the account exists). */
  forgotPassword(email) {
    return this.#http.post('/api/v1/auth/password/forgot', { email });
  }

  /**
   * Set a new password with the emailed token; signs out every session. 204;
   * 422 RESET_TOKEN_INVALID, or VALIDATION_FAILED (field newPassword) for a weak password.
   */
  resetPassword({ token, newPassword }) {
    return this.#http.post('/api/v1/auth/password/reset', { token, newPassword });
  }

  /**
   * Change the password (signed in) and sign out the user's other sessions. 204;
   * 422 INCORRECT_PASSWORD (field currentPassword) or VALIDATION_FAILED (field newPassword).
   */
  changePassword({ currentPassword, newPassword }) {
    return this.#http.put('/api/v1/auth/password', { currentPassword, newPassword });
  }
}

export class UsersApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /** The signed-in user's own account (UserOut). */
  me() {
    return this.#http.get('/api/v1/users/me');
  }

  /**
   * Partial update; only the fields sent change. Returns UserOut.
   * Any of: name, college, bio (<=500), phone, avatar / cover (data:image/... URLs,
   * <=1.5 MB / 2.5 MB), links [{label, url}] (<=20, http(s) only),
   * preferences {emailNotifications?, assessmentReminders?, profileVisibility?}.
   */
  updateMe(changes) {
    return this.#http.patch('/api/v1/users/me', changes);
  }

  /** Delete the account and sign out everywhere. 204. */
  deleteMe() {
    return this.#http.delete('/api/v1/users/me');
  }

  /** @returns {Promise<{items: {id, name, avatar, college, bio, links}[], nextCursor: string|null}>} */
  search(q, { limit, cursor } = {}) {
    return this.#http.get('/api/v1/users', { query: { q, limit, cursor } });
  }

  /** Public profile {id, name, avatar, college, bio, links, cover, createdAt, email} (email only for yourself). */
  get(userId) {
    return this.#http.get(`/api/v1/users/${encodeURIComponent(userId)}`);
  }

  /** Public. @returns {Promise<{items: string[], otherValue: string}>} otherValue is the "Other college" sentinel. */
  colleges() {
    return this.#http.get('/api/v1/colleges');
  }
}
