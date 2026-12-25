/**
 * College picker control: a select over the directory with "Other college"
 * revealing a free-text input. Falls back to a plain text input when the
 * directory cannot be loaded, so sign-up never gets stuck.
 */
import { html, raw, render } from '../../../core/dom.js';
import { DEFAULT_OTHER_VALUE, collegeOptions, collegeSelection, resolveCollege } from '../model/college.js';

export class CollegeField {
  #host;
  #items = [];
  #otherValue = DEFAULT_OTHER_VALUE;
  #pending = '';
  #id;

  /**
   * @param {HTMLElement} host empty container inside a form
   * @param {{load: () => Promise<{items: string[], otherValue?: string}>, value?: string, id?: string}} options
   */
  constructor(host, { load, value = '', id = 'college' }) {
    this.#host = host;
    this.#pending = value;
    this.#id = id;
    this.#renderText();
    load().then((directory) => {
      if (!host.isConnected) return;
      this.#items = Array.isArray(directory?.items) ? directory.items : [];
      this.#otherValue = directory?.otherValue || DEFAULT_OTHER_VALUE;
      if (this.#items.length) this.#renderSelect(this.value);
    }).catch(() => { /* keep the text input */ });
  }

  /** The college to send (trimmed). */
  get value() {
    const select = this.#host.querySelector('select');
    const text = this.#host.querySelector('input');
    if (!select) return String(text?.value ?? this.#pending).trim();
    return resolveCollege(select.value, text?.value, this.#otherValue);
  }

  set value(value) {
    this.#pending = value ?? '';
    if (this.#host.querySelector('select')) this.#renderSelect(this.#pending);
    else this.#renderText();
  }

  #renderText() {
    render(this.#host, html`
      <input class="input" id="${this.#id}" name="college" autocomplete="organization"
             maxlength="180" placeholder="Your college or university" value="${this.#pending}"/>`);
  }

  #renderSelect(value) {
    const { select, other } = collegeSelection(value, this.#items, this.#otherValue);
    render(this.#host, html`
      <select class="select" id="${this.#id}" name="college" aria-label="College or university">
        ${raw(collegeOptions(this.#items, this.#otherValue).map((o) => html`
          <option value="${o.value}" ${o.value === select ? 'selected' : ''}>${o.label}</option>`).join(''))}
      </select>
      <input class="input auth-college-other" name="collegeOther" maxlength="180"
             placeholder="Enter your college or university" value="${other}" aria-label="College or university name"
             ${select === this.#otherValue ? '' : 'hidden'}/>`);
    const selectEl = this.#host.querySelector('select');
    const otherEl = this.#host.querySelector('input');
    selectEl.addEventListener('change', () => {
      const custom = selectEl.value === this.#otherValue;
      otherEl.hidden = !custom;
      if (custom) otherEl.focus();
    });
  }
}
