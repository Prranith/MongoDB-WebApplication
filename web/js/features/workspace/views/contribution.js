/**
 * Mounting contributed UI (runner views, side-panel sections, docked tools)
 * behind one error boundary: a contribution that throws while mounting shows
 * a fallback, and one that throws while cleaning up is logged. Neither can
 * break the IDE.
 */

/**
 * @param {HTMLElement} host
 * @param {(host: HTMLElement) => (Function|null|void)} mount  the contribution's mount; may return a cleanup
 * @param {{name: string, fallback: (host: HTMLElement) => void}} options
 *   name for the console (`tool "assistant"`), fallback renders into `host` after a failed mount
 * @returns {() => void} unmount: runs the contribution's cleanup
 */
export function mountContribution(host, mount, { name, fallback }) {
  let cleanup = null;
  try {
    cleanup = mount(host) ?? null;
  } catch (error) {
    console.error(`[workspace] ${name} failed to mount`, error);
    fallback(host);
  }
  return () => {
    try {
      if (typeof cleanup === 'function') cleanup();
    } catch (error) {
      console.error(`[workspace] ${name} cleanup failed`, error);
    }
  };
}
