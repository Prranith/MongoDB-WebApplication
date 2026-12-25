/**
 * Presenter (MVP) for /account: which tab is shown, the profile hero and
 * side rail kept in step with the session, photo/cover actions and sign out.
 * DOM-free; the tab contents are mounted by the view.
 *
 * View port: paintProfile(user), selectTab(id), pickImage(kind).
 */

/** The account tabs, in order. */
export const ACCOUNT_TABS = Object.freeze([
  { id: 'profile', label: 'Personal information' },
  { id: 'links', label: 'Social links' },
  { id: 'preferences', label: 'Preferences' },
  { id: 'security', label: 'Security' },
  { id: 'people', label: 'Discover people' },
]);

/** The requested tab when it exists, otherwise the profile tab. */
export const resolveTab = (requested) => (ACCOUNT_TABS.some((t) => t.id === requested) ? requested : 'profile');

/**
 * Parse a media button's action, e.g. "avatar:remove".
 * @returns {{kind: 'avatar'|'cover', remove: boolean}}
 */
export function mediaAction(spec) {
  const [kind, action] = String(spec).split(':');
  return { kind, remove: action === 'remove' };
}

export class AccountPagePresenter {
  #account;
  #images;
  #navigate;
  #view;
  #tab;

  /**
   * @param {object} deps
   * @param {Pick<import('../services/account-service.js').AccountService, 'user'|'signOut'>} deps.account
   * @param {Pick<import('./profile-image-presenter.js').ProfileImagePresenter, 'save'>} deps.images
   * @param {(path: string, options?: object) => void} deps.navigate
   * @param {object} deps.view
   * @param {string} [deps.initialTab]
   */
  constructor({ account, images, navigate, view, initialTab }) {
    this.#account = account;
    this.#images = images;
    this.#navigate = navigate;
    this.#view = view;
    this.#tab = resolveTab(initialTab);
  }

  get tab() {
    return this.#tab;
  }

  start() {
    this.#view.paintProfile(this.#account.user);
    this.#view.selectTab(this.#tab);
  }

  selectTab(id) {
    this.#tab = resolveTab(id);
    this.#view.selectTab(this.#tab);
  }

  /** The session's user changed: repaint, or leave once signed out. */
  userChanged(user) {
    if (!user) {
      this.#navigate('/', { replace: true });
      return;
    }
    this.#view.paintProfile(user);
  }

  /** A "Change/Remove photo/cover" button. */
  media(spec) {
    const { kind, remove } = mediaAction(spec);
    if (remove) this.#images.save(kind, null);
    else this.#view.pickImage(kind);
  }

  /** A file was picked for the avatar or cover. */
  imageChosen(kind, file) {
    if (file) this.#images.save(kind, file);
  }

  signOut() {
    return this.#account.signOut();
  }
}
