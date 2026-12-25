/**
 * Presenter (MVP) for the profile photo and cover image: check the chosen
 * file, encode it and save it straight away, or remove the image. DOM-free:
 * reading the file is an injected port (FileReader in the browser).
 */
import { IMAGE_LIMITS, dataUrlFits, imageFileProblem } from '../model/profile.js';

export class ProfileImagePresenter {
  #account;
  #readFile;
  #notify;

  /**
   * @param {object} deps
   * @param {Pick<import('../services/account-service.js').AccountService, 'saveImage'>} deps.account
   * @param {(file: File) => Promise<string>} deps.readFile  a file as a data URL
   * @param {{message: Function, failure: (error: unknown, fallback: string) => void}} deps.notify
   */
  constructor({ account, readFile, notify }) {
    this.#account = account;
    this.#readFile = readFile;
    this.#notify = notify;
  }

  /**
   * @param {'avatar'|'cover'} kind
   * @param {File|null} file null removes the image
   */
  async save(kind, file) {
    const { label, hint } = IMAGE_LIMITS[kind];
    let value = '';
    if (file) {
      const problem = imageFileProblem(file, kind);
      if (problem) return this.#notify.message(problem, 'error');
      value = await this.#readFile(file);
      if (!dataUrlFits(value, kind)) return this.#notify.message(`${label} must be smaller than ${hint}.`, 'error');
    }
    try {
      await this.#account.saveImage(kind, value);
      this.#notify.message(file ? `${label} updated.` : `${label} removed.`, 'success');
    } catch (error) {
      this.#notify.failure(error, `Could not save the ${label.toLowerCase()}.`);
    }
    return undefined;
  }
}
