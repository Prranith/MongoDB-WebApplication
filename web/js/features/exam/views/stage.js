/**
 * Mounting exam screens. A room moves between screens (join → waiting →
 * paper → outcome) with different layouts, so each screen is its own mount;
 * the AbortSignal passed to a screen is aborted when it is replaced or the
 * user navigates away, and late async work checks it before touching the page.
 */

/**
 * @param {object} ctx  AppContext
 * @param {{layout?: 'app'|'bare'|'workspace', name: string}} options
 * @param {(host: HTMLElement, signal: AbortSignal) => (void|(() => void))} setup
 * @returns {Promise<() => void>}
 */
export function mountStage(ctx, { layout = 'app', name }, setup) {
  // The kernel's ViewHost owns the per-mount AbortSignal (aborted before the cleanup runs).
  return ctx.view.mount((host, { signal }) => setup(host, signal), { layout, name });
}
