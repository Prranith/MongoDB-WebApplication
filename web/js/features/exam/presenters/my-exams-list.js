/**
 * "Your exams" on the portal (presenter, MVP): the signed-in mentor's exams
 * from the server, filtered by status and paged with "Show more". The list
 * moves through explicit phases (loading -> ready | offline | error); when
 * the server cannot be reached it falls back to the mentor rooms this browser
 * remembers. DOM-free: the exams client, the room memory and the `ui` port
 * are injected.
 */
import { Store } from '../../../core/store.js';
import { appendPage, isOffline, rememberedMine } from '../model/my-exams.js';

export const MY_EXAMS_PAGE = 10;

const isAbort = (error) => error?.name === 'AbortError';

export class MyExamsList {
  #exams;
  #remembered;
  #ui;
  #onItems;
  #controller = null;

  /**
   * @param {{exams: object, remembered: () => object[], ui: {toastError: Function},
   *          onItems?: (items: object[]) => void}} deps  `remembered` gives this device's recent rooms
   */
  constructor({ exams, remembered, ui, onItems = () => {} }) {
    this.#exams = exams;
    this.#remembered = remembered;
    this.#ui = ui;
    this.#onItems = onItems;
    this.state = new Store({ filter: '', items: [], total: 0, nextCursor: null, phase: 'loading', error: '', revision: 0 });
  }

  /** The rooms remembered on this device, as list entries (the offline view). */
  rememberedItems() { return rememberedMine(this.#remembered()); }

  /** Switch the status filter; false when it is already active. */
  setFilter(filter) {
    if (filter === this.state.get('filter')) return false;
    this.state.set({ filter });
    this.load();
    return true;
  }

  async load({ more = false } = {}) {
    this.#controller?.abort();
    const controller = new AbortController();
    this.#controller = controller;
    const { filter, nextCursor, items } = this.state.state;
    if (!more) this.state.set({ phase: 'loading' });
    try {
      const page = await this.#exams.mine({ status: filter, limit: MY_EXAMS_PAGE, cursor: more ? nextCursor : undefined },
        { signal: controller.signal });
      const next = more ? appendPage(items, page.items) : page.items ?? [];
      this.state.set({ items: next, total: page.total ?? next.length, nextCursor: page.nextCursor ?? null, phase: 'ready' });
      this.#onItems(next);
    } catch (error) {
      if (isAbort(error) || controller.signal.aborted) return;
      this.#failed(error, more);
    }
  }

  #failed(error, more) {
    if (more) {
      this.#ui.toastError(error);
      this.state.set({ revision: this.state.get('revision') + 1 }); // repaint re-enables "Show more"
      return;
    }
    const phase = isOffline(error) ? 'offline' : 'error';
    this.state.set({ phase, error: error?.message || 'Could not load your exams.' });
    this.#onItems(phase === 'offline' ? this.rememberedItems() : []);
  }

  destroy() { this.#controller?.abort(); }
}
