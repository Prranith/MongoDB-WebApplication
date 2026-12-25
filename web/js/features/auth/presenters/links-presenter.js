/**
 * Presenter (MVP) for the "Social links" tab: adding and removing rows,
 * validating them and saving through the AccountService. DOM-free.
 *
 * View port: showRows(links), focusLastRow(), status(text, kind),
 * showProblems(problems), clearProblems(), busy(label) → restore().
 */
import { normalizeLinks } from '../model/profile.js';
import { MAX_LINKS, validateLinks } from '../model/validation.js';
import { submitForm } from './form-submission.js';

const EMPTY_ROW = Object.freeze({ label: '', url: '' });

/**
 * Turn the edited rows into links to save, or problems that point at the
 * input row they came from (blank rows are skipped, so indexes shift).
 * @param {{label: string, url: string}[]} rows as typed, one per input row
 * @returns {{links: object[], problems: null} | {links: null, problems: {message: string, fields: object}}}
 */
export function prepareLinks(rows) {
  const kept = rows.map((row, index) => ({ ...row, index })).filter((row) => row.url.trim());
  const links = normalizeLinks(kept);
  const problems = validateLinks(links);
  if (!problems) return { links, problems: null };
  const [, i] = Object.keys(problems.fields)[0]?.match(/^links\.(\d+)\./) ?? [];
  const fields = i === undefined ? problems.fields : { [`links.${kept[Number(i)].index}.url`]: problems.message };
  return { links: null, problems: { ...problems, fields } };
}

export class LinksPresenter {
  #account;
  #view;
  #notify;

  /**
   * @param {object} deps
   * @param {Pick<import('../services/account-service.js').AccountService, 'user'|'saveLinks'>} deps.account
   * @param {object} deps.view
   * @param {{message: (text: string, kind?: string) => void}} deps.notify
   */
  constructor({ account, view, notify }) {
    this.#account = account;
    this.#view = view;
    this.#notify = notify;
  }

  /** Whether another row may be added. */
  canAdd(count) {
    return count < MAX_LINKS;
  }

  start() {
    this.#view.showRows(this.#account.user?.links ?? []);
  }

  add(rows) {
    if (!this.canAdd(rows.length)) return;
    this.#view.showRows([...rows, { ...EMPTY_ROW }]);
    this.#view.focusLastRow();
  }

  remove(rows, index) {
    this.#view.showRows(rows.filter((_, i) => i !== index));
  }

  /** @param {{label: string, url: string}[]} rows */
  save(rows) {
    const { links, problems } = prepareLinks(rows);
    return submitForm(this.#view, {
      problems,
      clear: false,
      busy: 'Saving links…',
      request: () => this.#account.saveLinks(links),
      done: (user) => {
        this.#view.showRows(user.links ?? []);
        this.#view.status('Links saved.', 'success');
        this.#notify.message('Links saved.', 'success');
      },
    });
  }
}
