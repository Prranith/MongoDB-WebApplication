/**
 * The page area. Exactly one view is mounted at a time; mounting a new one
 * tears down the previous view (listeners, timers, sockets) via its cleanup.
 *
 *   ctx.view.mount((host, { signal }) => { ...render into host...; return () => cleanup(); },
 *                  { layout: 'app' | 'bare', name: 'exam-paper' });
 *
 * layout 'app' shows the global header/navigation; 'bare' is full-screen
 * (exam paper, meeting room).
 *
 * Each mount gets its own AbortSignal, aborted when the view is replaced, so
 * late async work can stop before touching the page. A setup that finishes
 * after a newer mount started is stale: its cleanup runs at once and it never
 * becomes the current view.
 *
 * Pattern: Template Method for the mount lifecycle, guarded by a generation
 * token (stale async results are discarded).
 */
import { APP_EVENTS } from '../contracts/events.js';

/** Kept for existing imports; the registry lives in ./extensions.js. */
export { Extensions } from './extensions.js';

const runCleanup = (cleanup) => {
  if (typeof cleanup !== 'function') return;
  try { cleanup(); } catch (error) { console.error('[view] cleanup failed', error); }
};

export class ViewHost {
  #host;
  #cleanup = null;
  #events;
  #generation = 0;
  #controller = null;

  constructor(host, { events } = {}) {
    this.#host = host;
    this.#events = events;
  }

  get element() {
    return this.#host;
  }

  /**
   * @param {(host: HTMLElement, mount: {signal: AbortSignal}) => (void|(() => void)|Promise<void|(() => void)>)} setup
   * @param {{layout?: string, name?: string}} [options]
   * @returns {Promise<() => void>} disposer; a no-op once a newer view is mounted
   */
  async mount(setup, { layout = 'app', name = '' } = {}) {
    this.unmount();
    const generation = this.#generation;
    const controller = new AbortController();
    this.#controller = controller;
    document.body.dataset.layout = layout;
    document.body.dataset.view = name;
    this.#host.replaceChildren();
    this.#host.scrollTop = 0;
    let cleanup;
    try {
      cleanup = await setup(this.#host, { signal: controller.signal });
    } catch (error) {
      controller.abort(); // a failed setup must not leave late async work running
      throw error;
    }
    if (generation !== this.#generation) {
      runCleanup(cleanup);
      return () => {};
    }
    this.#cleanup = typeof cleanup === 'function' ? cleanup : null;
    this.#events?.emit(APP_EVENTS.VIEW_MOUNTED, { name, layout });
    return () => { if (generation === this.#generation) this.unmount(); };
  }

  unmount() {
    this.#controller?.abort();
    this.#controller = null;
    this.#generation += 1;
    runCleanup(this.#cleanup);
    this.#cleanup = null;
  }
}
