/**
 * AccountService (Facade): the signed-in user's own account. Every change goes
 * to the identity API and the updated profile is written back to the session,
 * so the views never touch the HTTP client or the session store directly.
 */
export class AccountService {
  #users;
  #auth;
  #session;

  /**
   * @param {object} deps
   * @param {import('../../../api/auth.js').UsersApi} deps.users  ctx.api.users
   * @param {import('../../../api/auth.js').AuthApi} deps.auth    ctx.api.auth
   * @param {Pick<import('../session.js').SessionController, 'user'|'updated'|'cleared'|'signOut'>} deps.session
   */
  constructor({ users, auth, session }) {
    this.#users = users;
    this.#auth = auth;
    this.#session = session;
  }

  /** The signed-in user (UserOut) or null. */
  get user() {
    return this.#session.user;
  }

  /** Name, phone, college and bio: only the fields given change. @returns {Promise<object>} UserOut */
  updateProfile(patch) {
    return this.#update(patch);
  }

  savePreferences(preferences) {
    return this.#update({ preferences });
  }

  saveLinks(links) {
    return this.#update({ links });
  }

  /**
   * @param {'avatar'|'cover'} kind
   * @param {string} dataUrl a data:image/... URL, or '' to remove the image
   */
  saveImage(kind, dataUrl) {
    return this.#update({ [kind]: dataUrl });
  }

  /** The server signs the other sessions out. */
  changePassword({ currentPassword, newPassword }) {
    return this.#auth.changePassword({ currentPassword, newPassword });
  }

  /** Delete the account for good and forget the local session. */
  async deleteAccount() {
    await this.#users.deleteMe();
    this.#session.cleared();
  }

  signOut() {
    return this.#session.signOut();
  }

  async #update(changes) {
    const user = await this.#users.updateMe(changes);
    this.#session.updated(user);
    return user;
  }
}
